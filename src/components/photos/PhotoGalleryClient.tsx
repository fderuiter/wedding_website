'use client';

import { useState, useEffect, useCallback, useRef, useMemo, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import type {
  GuestUploadQueueSummary,
  UploadedPhoto,
} from './GuestPhotoDropzone';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { MediaImage } from '@/components/MediaImage';
import { Button } from '@/components/ui/Button';
import { Overlay } from '@/components/ui/Overlay';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import { triggerNativeExportDownload } from '@/utils/exportDownload';
import { withBasePath } from '@/lib/basePath';
import { useOptionalDemo } from '@/components/demo/DemoContext';
import { useStaticDemoPageOverrides } from '@/lib/staticDemo/runtime';

export type PhotoCategory = 'curated' | 'guest';

export interface PublicPhotoItem {
  id?: string;
  mediaId?: string;
  url: string;
  title?: string;
  altText?: string;
  caption?: string;
  uploaderName?: string;
  isGuestUpload?: boolean;
  category?: PhotoCategory;
  createdAt?: string;
  updatedAt?: string;
  displayOrder?: number;
}

interface NormalizedPhotoItem extends PublicPhotoItem {
  category: PhotoCategory;
}

interface PhotoSlideAnchor {
  id?: string;
  url: string;
}

const EMPTY_UPLOAD_QUEUE_SUMMARY: GuestUploadQueueSummary = {
  totalCount: 0,
  sessionTotalCount: 0,
  stagedCount: 0,
  stagedBatchCount: 0,
  stagedCaptionCount: 0,
  pendingCount: 0,
  uploadingCount: 0,
  activeCount: 0,
  completedCount: 0,
  sessionCompletedCount: 0,
  publishedLiveCount: 0,
  pendingReviewCount: 0,
  errorCount: 0,
  retryableFailedCount: 0,
  progressPercent: 0,
  uploaderName: '',
};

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

function doesPhotoMatchAnchor(photo: NormalizedPhotoItem, anchor: PhotoSlideAnchor): boolean {
  return anchor.id ? photo.id === anchor.id : photo.url === anchor.url;
}

function formatPhotoAccessibleLabel(photo: NormalizedPhotoItem, fallbackLabel: string): string {
  const baseLabel = photo.caption || photo.title || fallbackLabel;
  const uploader = photo.uploaderName?.trim();
  if (!uploader) {
    return baseLabel;
  }
  if (baseLabel.toLowerCase().includes(uploader.toLowerCase())) {
    return baseLabel;
  }
  return `${baseLabel}, shared by ${uploader}`;
}

export interface PhotoGalleryClientProps {
  initialPhotos: (PublicPhotoItem | string)[];
  defaultTab?: PhotoCategory;
  isAdmin?: boolean;
  defaultUploaderName?: string;
}

function normalizeInitialPhotos(items: (PublicPhotoItem | string)[]): NormalizedPhotoItem[] {
  return items
    .map((item, index): NormalizedPhotoItem | null => {
      if (typeof item === 'string') {
        if (!item) return null;
        return {
          url: item,
          title: `Wedding photo ${index + 1}`,
          isGuestUpload: false,
          category: 'curated',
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

function reconcileGalleryPhotos(
  prevPhotos: readonly NormalizedPhotoItem[],
  incomingPhotos: NormalizedPhotoItem[],
  activeIds: readonly string[] | null
): { photos: NormalizedPhotoItem[]; hasUnknownActiveId: boolean } {
  if (activeIds === null) {
    return {
      photos: sortPhotosByDisplayOrder(incomingPhotos),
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
      };
    })
    .filter((item): item is NormalizedPhotoItem => item !== null);
}

const GALLERY_POLL_INTERVAL_MS = 30_000;

function derivePhotoDownloadFilename(photo: NormalizedPhotoItem, fallbackIndex: number): string {
  const urlPath = photo.url.split('?')[0]?.split('#')[0] || '';
  const extMatch = urlPath.match(/\.(jpe?g|png|webp|ico)$/i);
  const ext = extMatch ? extMatch[0].toLowerCase() : '.jpg';
  const rawLabel = (photo.caption || photo.title || `wedding-photo-${fallbackIndex + 1}`).trim();
  const safeStem = rawLabel
    .replace(/\.(jpe?g|png|webp|ico)$/i, '')
    .replace(/[^a-zA-Z0-9._ -]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 72);
  return `${safeStem || `wedding-photo-${fallbackIndex + 1}`}${ext}`;
}

function buildSinglePhotoDownloadHref(photo: NormalizedPhotoItem, fallbackIndex: number): {
  href: string;
  filename: string;
} {
  const filename = derivePhotoDownloadFilename(photo, fallbackIndex);
  const rawUrl = photo.url.trim();
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) {
    return { href: rawUrl, filename };
  }
  const resolved = rawUrl.startsWith('/') ? withBasePath(rawUrl) : rawUrl;
  if (
    rawUrl.startsWith('/uploads/') ||
    rawUrl.startsWith('/api/uploads/') ||
    resolved.includes('/uploads/')
  ) {
    const separator = resolved.includes('?') ? '&' : '?';
    return {
      href: `${resolved}${separator}download=1&filename=${encodeURIComponent(filename)}`,
      filename,
    };
  }
  return { href: resolved, filename };
}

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

const emptySubscribe = () => () => {};
const getClientHydratedSnapshot = () => true;
const getServerHydratedSnapshot = () => false;

export function PhotoGalleryClient({
  initialPhotos,
  defaultTab,
  isAdmin: initialIsAdmin = false,
  defaultUploaderName,
}: PhotoGalleryClientProps) {
  const toast = useOptionalToast();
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

  const initialLatestTimestamp = useMemo(
    () => getMaxPhotoTimestamp(initialPhotos),
    [initialPhotos]
  );
  const latestTimestampRef = useRef<string | null>(initialLatestTimestamp);

  useEffect(() => {
    localPhotosRef.current = localPhotos;
  }, [localPhotos]);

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
  const [openPhotoAnchor, setOpenPhotoAnchor] = useState<PhotoSlideAnchor | null>(null);
  const [uploadQueueSummary, setUploadQueueSummary] = useState<GuestUploadQueueSummary>(
    EMPTY_UPLOAD_QUEUE_SUMMARY
  );
  const [selectedUrls, setSelectedUrls] = useState<Set<string>>(new Set());
  const [isExporting, setIsExporting] = useState(false);
  const activeTabRef = useRef<PhotoCategory>(activeTab);
  const openPhotoAnchorRef = useRef<PhotoSlideAnchor | null>(openPhotoAnchor);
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
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const guestDropzoneRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    openPhotoAnchorRef.current = openPhotoAnchor;
  }, [openPhotoAnchor]);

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

      return {
        rawList: rawList as (PublicPhotoItem | string)[],
        activeIds,
      };
    };

    const applyReconciledPhotos = (nextPhotos: NormalizedPhotoItem[]) => {
      const prevPhotos = localPhotosRef.current;
      if (arePhotoListsEquivalent(prevPhotos, nextPhotos)) {
        return;
      }

      const currentTab = activeTabRef.current;
      const nextVisible = getVisiblePhotosForTab(nextPhotos, currentTab);

      const currentOpenAnchor = openPhotoAnchorRef.current;
      if (currentOpenAnchor) {
        const stillVisible = nextVisible.some((p) => doesPhotoMatchAnchor(p, currentOpenAnchor));
        if (!stillVisible) {
          openPhotoAnchorRef.current = null;
          setOpenPhotoAnchor(null);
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

        advanceServerCursor(fetched.rawList);
        const normalizedIncoming = normalizeInitialPhotos(fetched.rawList);
        const reconciled = reconcileGalleryPhotos(
          localPhotosRef.current,
          normalizedIncoming,
          fetched.activeIds
        );

        if (cursor && reconciled.hasUnknownActiveId) {
          const resynced = await fetchPhotosPayload(null);
          if (resynced && !cancelled) {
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
  }, [demoOverrides, hasDraftOverride, isDemoMode, requestFocusHandoff, resolveFallbackGalleryControl]);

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

  const visibleSelectedUrls = visiblePhotos.filter((p) => selectedUrls.has(p.url));
  const visibleSelectedCount = visibleSelectedUrls.length;
  const isAllSelectedInView = visiblePhotos.length > 0 && visibleSelectedCount === visiblePhotos.length;

  const openLightbox = (index: number, element?: HTMLElement) => {
    const targetPhoto = visiblePhotos[index];
    if (!targetPhoto) return;
    const anchor: PhotoSlideAnchor = {
      ...(targetPhoto.id ? { id: targetPhoto.id } : {}),
      url: targetPhoto.url,
    };
    triggerPhotoAnchorRef.current = anchor;
    triggerButtonRef.current = element || (document.activeElement as HTMLElement) || null;
    openPhotoAnchorRef.current = anchor;
    setOpenPhotoAnchor(anchor);
  };

  const closeLightbox = useCallback(() => {
    const restoreAnchor = triggerPhotoAnchorRef.current ?? openPhotoAnchorRef.current;
    openPhotoAnchorRef.current = null;
    setOpenPhotoAnchor(null);
    requestFocusHandoff(
      () => resolveTriggerRestoreTarget(restoreAnchor) ?? resolveFallbackGalleryControl(),
      { fallback: () => resolveFallbackGalleryControl() }
    );
    triggerButtonRef.current = null;
    triggerPhotoAnchorRef.current = null;
  }, [requestFocusHandoff, resolveTriggerRestoreTarget, resolveFallbackGalleryControl]);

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
    setPhotos((prev) => {
      const next: NormalizedPhotoItem[] = [
        {
          id: uploaded.nodeId || uploaded.id,
          ...(uploaded.id ? { mediaId: uploaded.id } : {}),
          url: uploadedUrl,
          title: resolvedTitle,
          ...(explicitAltText ? { altText: explicitAltText } : {}),
          ...(caption ? { caption } : {}),
          ...(uploaderName ? { uploaderName } : {}),
          isGuestUpload: true,
          category: 'guest',
        },
        ...prev,
      ];
      localPhotosRef.current = next;
      photosRef.current = next;
      return next;
    });
  }, []);

  const toggleSelect = (url: string) => {
    setSelectedUrls((prev) => {
      const next = new Set(prev);
      if (next.has(url)) {
        next.delete(url);
      } else {
        next.add(url);
      }
      return next;
    });
  };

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
    setActiveTab(tab);
    openPhotoAnchorRef.current = null;
    setOpenPhotoAnchor(null);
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
    setActiveTab('guest');
    openPhotoAnchorRef.current = null;
    setOpenPhotoAnchor(null);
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
  }, [requestFocusHandoff]);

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

  const visiblePhotosCount = visiblePhotos.length;
  const hasMultiplePhotos = visiblePhotosCount > 1;
  const selectedPhotoIndex = useMemo(() => {
    if (!openPhotoAnchor) return null;
    const idx = visiblePhotos.findIndex((p) => doesPhotoMatchAnchor(p, openPhotoAnchor));
    return idx !== -1 ? idx : null;
  }, [openPhotoAnchor, visiblePhotos]);

  const currentPhoto =
    selectedPhotoIndex !== null &&
    selectedPhotoIndex >= 0 &&
    selectedPhotoIndex < visiblePhotosCount
      ? visiblePhotos[selectedPhotoIndex]
      : null;

  const handlePrev = useCallback(() => {
    if (!hasMultiplePhotos || selectedPhotoIndex === null) return;
    const prevIndex = selectedPhotoIndex === 0 ? visiblePhotosCount - 1 : selectedPhotoIndex - 1;
    const target = visiblePhotos[prevIndex];
    if (!target) return;
    const nextAnchor: PhotoSlideAnchor = {
      ...(target.id ? { id: target.id } : {}),
      url: target.url,
    };
    openPhotoAnchorRef.current = nextAnchor;
    setOpenPhotoAnchor(nextAnchor);
  }, [hasMultiplePhotos, selectedPhotoIndex, visiblePhotos, visiblePhotosCount]);

  const handleNext = useCallback(() => {
    if (!hasMultiplePhotos || selectedPhotoIndex === null) return;
    const nextIndex = selectedPhotoIndex === visiblePhotosCount - 1 ? 0 : selectedPhotoIndex + 1;
    const target = visiblePhotos[nextIndex];
    if (!target) return;
    const nextAnchor: PhotoSlideAnchor = {
      ...(target.id ? { id: target.id } : {}),
      url: target.url,
    };
    openPhotoAnchorRef.current = nextAnchor;
    setOpenPhotoAnchor(nextAnchor);
  }, [hasMultiplePhotos, selectedPhotoIndex, visiblePhotos, visiblePhotosCount]);

  const isLightboxOpen = Boolean(currentPhoto && selectedPhotoIndex !== null);

  useEffect(() => {
    if (!isLightboxOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        handlePrev();
      } else if (e.key === 'ArrowRight') {
        handleNext();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isLightboxOpen, handlePrev, handleNext]);

  const hasCrossTabUploadActivity =
    uploadQueueSummary.activeCount > 0 ||
    uploadQueueSummary.stagedCount > 0 ||
    uploadQueueSummary.errorCount > 0 ||
    uploadQueueSummary.sessionCompletedCount > 0;

  const crossTabBannerHeadline = (() => {
    if (uploadQueueSummary.activeCount > 0) {
      const batchTotal =
        uploadQueueSummary.activeCount +
        uploadQueueSummary.sessionCompletedCount +
        uploadQueueSummary.errorCount;
      const inProgressIndex = Math.min(
        uploadQueueSummary.sessionCompletedCount + uploadQueueSummary.uploadingCount,
        batchTotal
      );
      return `Uploading ${inProgressIndex} of ${batchTotal} ${batchTotal === 1 ? 'photo' : 'photos'} in Guest Uploads`;
    }
    if (uploadQueueSummary.stagedCount > 0) {
      const photoWord = uploadQueueSummary.stagedCount === 1 ? 'photo' : 'photos';
      return `${uploadQueueSummary.stagedCount} ${photoWord} staged in Guest Uploads`;
    }
    if (uploadQueueSummary.sessionCompletedCount > 0 && uploadQueueSummary.errorCount > 0) {
      return `${uploadQueueSummary.sessionCompletedCount} uploaded, ${uploadQueueSummary.errorCount} failed in Guest Uploads`;
    }
    if (uploadQueueSummary.errorCount > 0) {
      const word = uploadQueueSummary.errorCount === 1 ? 'upload' : 'uploads';
      return `${uploadQueueSummary.errorCount} ${word} failed in Guest Uploads`;
    }
    if (uploadQueueSummary.sessionCompletedCount > 0) {
      const word = uploadQueueSummary.sessionCompletedCount === 1 ? 'photo' : 'photos';
      return `${uploadQueueSummary.sessionCompletedCount} ${word} uploaded in Guest Uploads`;
    }
    return '';
  })();

  const crossTabBannerDetail = (() => {
    const uploaderSuffix = uploadQueueSummary.uploaderName
      ? ` for ${uploadQueueSummary.uploaderName}`
      : '';
    if (uploadQueueSummary.stagedCaptionCount > 0) {
      const captionWord = uploadQueueSummary.stagedCaptionCount === 1 ? 'caption' : 'captions';
      return `${uploadQueueSummary.stagedCaptionCount} staged ${captionWord} saved${uploaderSuffix}`;
    }
    if (uploadQueueSummary.stagedCount > 0) {
      const batchWord = uploadQueueSummary.stagedBatchCount === 1 ? 'batch' : 'batches';
      return `Ready to upload in ${uploadQueueSummary.stagedBatchCount} ${batchWord}${uploaderSuffix}`;
    }
    if (uploadQueueSummary.activeCount > 0) {
      return uploadQueueSummary.uploaderName
        ? `Uploads continue in the background for ${uploadQueueSummary.uploaderName}`
        : 'Uploads continue in the background while you browse';
    }
    if (uploadQueueSummary.errorCount > 0) {
      return 'Return to Guest Uploads to review or retry failed photos.';
    }
    if (uploadQueueSummary.sessionCompletedCount > 0) {
      return uploadQueueSummary.pendingReviewCount > 0
        ? 'Saved for couple review in Guest Uploads.'
        : 'Your shared photos are ready in Guest Uploads.';
    }
    return '';
  })();

  const crossTabLiveAnnouncement =
    activeTab !== 'guest' && crossTabBannerHeadline ? `${crossTabBannerHeadline}.` : '';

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
              count: curatedPhotos.length,
            },
            {
              value: 'guest',
              id: 'tab-guest',
              panelId: 'tabpanel-guest',
              'data-testid': 'tab-guest',
              icon: <Icon name="Upload" className="w-4 h-4 shrink-0" />,
              label: 'Guest Uploads',
              count: guestPhotos.length,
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

      {/* Persistent Cross-Tab Upload Live Region (outside hidden panels for VoiceOver/NVDA) */}
      <LiveStatusRegion data-testid="gallery-upload-live-status">
        {crossTabLiveAnnouncement}
      </LiveStatusRegion>

      {/* Slim Cross-Tab Upload Status Banner */}
      {activeTab !== 'guest' && hasCrossTabUploadActivity && crossTabBannerHeadline && (
        <section
          aria-label="Guest upload status"
          data-testid="cross-tab-upload-banner"
          className="bg-stone-50 dark:bg-stone-900/80 border border-stone-200 dark:border-stone-700 rounded-xl px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm"
        >
          <div className="flex items-start gap-3.5 flex-1 min-w-0">
            <div className="mt-0.5 p-2 rounded-lg bg-primary/10 text-[var(--color-primary-text,var(--color-primary,#B91C1C))] shrink-0">
              <Icon name="Upload" className="w-4 h-4" aria-hidden="true" />
            </div>
            <div className="flex-1 min-w-0 space-y-1.5">
              <p className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                {crossTabBannerHeadline}
              </p>
              {uploadQueueSummary.activeCount > 0 && (
                <div
                  role="progressbar"
                  aria-label="Guest photo upload progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={uploadQueueSummary.progressPercent}
                  data-testid="cross-tab-upload-progress"
                  className="w-full max-w-md h-1.5 bg-stone-200 dark:bg-stone-700 rounded-full overflow-hidden"
                >
                  <div
                    className="h-full bg-[var(--color-primary,#B91C1C)] rounded-full transition-all duration-300"
                    style={{ width: `${Math.max(5, Math.min(100, uploadQueueSummary.progressPercent))}%` }}
                  />
                </div>
              )}
              {crossTabBannerDetail && (
                <p className="text-xs text-[var(--color-muted-text,#4b5563)] dark:text-stone-300">
                  {crossTabBannerDetail}
                </p>
              )}
            </div>
          </div>
          <div className="shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleReturnToUploads}
              data-testid="return-to-uploads-btn"
              className="rounded-full"
            >
              Return to Uploads
            </Button>
          </div>
        </section>
      )}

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
                {isAllSelectedInView ? 'Deselect All' : 'Select All Photos'}
              </Button>
              {visibleSelectedCount > 0 && (
                <span className="text-xs text-[var(--color-muted-text,#4b5563)]">
                  ({visibleSelectedCount} of {visiblePhotos.length} selected)
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Curated Photos Tab Panel */}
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
            Curated Wedding Photos{curatedPhotos.length > 0 ? ` (${curatedPhotos.length})` : ''}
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

        {curatedPhotos.length > 0 ? (
          <div
            ref={curatedGridRef}
            tabIndex={-1}
            className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 focus:outline-none"
            data-testid="curated-photos-grid"
          >
            {curatedPhotos.map((photo, index) => {
              const isSelected = selectedUrls.has(photo.url);
              const downloadTarget = buildSinglePhotoDownloadHref(photo, index);
              const accessibleLabel = formatPhotoAccessibleLabel(
                photo,
                `curated photo ${index + 1}`
              );
              const imageAlt = photo.altText || photo.title || `Curated photo ${index + 1}`;
              return (
                <div
                  key={photo.id || index}
                  data-category={photo.category}
                  className={`group relative aspect-square rounded-2xl overflow-hidden cursor-pointer shadow-md border ${
                    isSelected
                      ? 'border-primary ring-2 ring-primary/50'
                      : 'border-stone-200 dark:border-stone-800'
                  } bg-stone-100 dark:bg-stone-900 transition-all hover:scale-[1.02]`}
                >
                  {/* Selection Checkbox (Admin Only) */}
                  {isAdmin && (
                    <label
                      className="absolute top-2 left-2 z-20 p-1 min-w-8 min-h-8 flex items-center justify-center bg-black/40 backdrop-blur-sm rounded-md cursor-pointer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelect(photo.url)}
                        aria-label={`Select ${accessibleLabel}`}
                        data-testid={
                          activeTab === 'curated'
                            ? `photo-checkbox-${index}`
                            : `curated-photo-checkbox-${index}`
                        }
                        className="w-6 h-6 rounded border-stone-300 text-primary focus:ring-primary cursor-pointer"
                      />
                    </label>
                  )}

                  <button
                    type="button"
                    data-category={photo.category}
                    data-photo-index={index}
                    onClick={(e) => openLightbox(index, e.currentTarget)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openLightbox(index, e.currentTarget);
                      }
                    }}
                    className="w-full h-full cursor-pointer text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
                    aria-label={`View ${accessibleLabel}`}
                    data-testid={
                      activeTab === 'curated'
                        ? `photo-thumbnail-${index}`
                        : `curated-photo-thumbnail-${index}`
                    }
                  >
                    <MediaImage
                      src={photo.url}
                      alt={imageAlt}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-end p-3 pointer-events-none"
                    >
                      <span className="text-xs font-medium text-white truncate">
                        {photo.title || `Curated photo ${index + 1}`}
                      </span>
                    </div>
                  </button>

                  <a
                    href={downloadTarget.href}
                    download={downloadTarget.filename}
                    onClick={(e) => e.stopPropagation()}
                    aria-label={`Save ${accessibleLabel}`}
                    data-testid={
                      activeTab === 'curated'
                        ? `download-photo-card-${index}`
                        : `curated-download-photo-card-${index}`
                    }
                    className="absolute top-2.5 right-2.5 z-20 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/95 dark:bg-stone-950/90 backdrop-blur-md text-stone-800 dark:text-stone-100 hover:text-[var(--color-primary-text,var(--color-primary,#B91C1C))] shadow-sm text-xs font-semibold hover:bg-white dark:hover:bg-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition"
                  >
                    <Icon name="Download" className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Save</span>
                  </a>
                </div>
              );
            })}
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
        )}
      </section>

      {/* Guest Photos Tab Panel (kept mounted with HTML hidden so uploads persist across tabs) */}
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
              onQueueSummaryChange={setUploadQueueSummary}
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
              Guest Shared Photos{guestPhotos.length > 0 ? ` (${guestPhotos.length})` : ''}
            </h2>
          </div>

          {guestPhotos.length > 0 ? (
            <div
              ref={guestGridRef}
              tabIndex={-1}
              className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 focus:outline-none"
              data-testid="guest-photos-grid"
            >
              {guestPhotos.map((photo, index) => {
                const isSelected = selectedUrls.has(photo.url);
                const primaryLabel = photo.caption || photo.title || 'Guest Photo';
                const uploaderLabel =
                  photo.uploaderName &&
                  !primaryLabel.toLowerCase().includes(photo.uploaderName.toLowerCase())
                    ? `Shared by ${photo.uploaderName}`
                    : undefined;
                const accessibleLabel = formatPhotoAccessibleLabel(
                  photo,
                  `guest photo ${index + 1}`
                );
                const imageAlt = photo.altText || photo.title || `Guest photo ${index + 1}`;
                const hasCustomAttribution = Boolean(photo.caption || photo.uploaderName);
                const downloadTarget = buildSinglePhotoDownloadHref(photo, index);
                return (
                  <div
                    key={photo.id || index}
                    data-category={photo.category}
                    className={`group relative aspect-square rounded-2xl overflow-hidden cursor-pointer shadow-md border ${
                      isSelected
                        ? 'border-primary ring-2 ring-primary/50'
                        : 'border-stone-200 dark:border-stone-800'
                    } bg-stone-100 dark:bg-stone-900 transition-all hover:scale-[1.02]`}
                  >
                    {/* Selection Checkbox (Admin Only) */}
                    {isAdmin && (
                      <label
                        className="absolute top-2 left-2 z-20 p-1 min-w-8 min-h-8 flex items-center justify-center bg-black/40 backdrop-blur-sm rounded-md cursor-pointer"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelect(photo.url)}
                          aria-label={`Select ${accessibleLabel}`}
                          data-testid={
                            activeTab === 'guest'
                              ? `photo-checkbox-${index}`
                              : `guest-photo-checkbox-${index}`
                          }
                          className="w-6 h-6 rounded border-stone-300 text-primary focus:ring-primary cursor-pointer"
                        />
                      </label>
                    )}

                    <button
                      type="button"
                      data-category={photo.category}
                      data-photo-index={index}
                      onClick={(e) => openLightbox(index, e.currentTarget)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          openLightbox(index, e.currentTarget);
                        }
                      }}
                      className="w-full h-full cursor-pointer text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
                      aria-label={`View ${accessibleLabel}`}
                      data-testid={
                        activeTab === 'guest'
                          ? `photo-thumbnail-${index}`
                          : `guest-photo-thumbnail-${index}`
                      }
                    >
                      <MediaImage
                        src={photo.url}
                        alt={imageAlt}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                      />
                    </button>

                    <a
                      href={downloadTarget.href}
                      download={downloadTarget.filename}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`Save ${accessibleLabel}`}
                      data-testid={
                        activeTab === 'guest'
                          ? `download-photo-card-${index}`
                          : `guest-download-photo-card-${index}`
                      }
                      className="absolute top-2.5 right-2.5 z-20 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/95 dark:bg-stone-950/90 backdrop-blur-md text-stone-800 dark:text-stone-100 hover:text-[var(--color-primary-text,var(--color-primary,#B91C1C))] shadow-sm text-xs font-semibold hover:bg-white dark:hover:bg-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition"
                    >
                      <Icon name="Download" className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>Save</span>
                    </a>

                    <div
                      aria-hidden="true"
                      className={`absolute inset-x-0 bottom-0 z-10 bg-stone-950/90 px-3 py-2 pointer-events-none transition-opacity ${
                        hasCustomAttribution
                          ? 'opacity-100'
                          : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                      }`}
                    >
                      <p className="text-xs font-medium text-white truncate">
                        {primaryLabel}
                      </p>
                      {uploaderLabel && (
                        <p
                          className="text-[11px] text-stone-200 truncate"
                          data-testid={`guest-photo-uploader-${index}`}
                        >
                          {uploaderLabel}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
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
          )}
        </section>
      </div>

      {/* Lightbox Modal via Shared Overlay Primitive */}
      <Overlay
        isOpen={isLightboxOpen}
        onClose={closeLightbox}
        role="dialog"
        aria-modal="true"
        aria-label="Photo Preview"
        modal={true}
        animationType="fade"
        triggerRef={triggerButtonRef}
        layoutClassName="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto select-none bg-black/80 backdrop-blur-sm"
        className="relative max-w-4xl max-h-[calc(100vh-2rem)] w-full h-full flex items-center justify-center"
      >
        {currentPhoto && selectedPhotoIndex !== null && (() => {
          const lightboxDownload = buildSinglePhotoDownloadHref(
            currentPhoto,
            selectedPhotoIndex
          );
          const lightboxAccessibleLabel = formatPhotoAccessibleLabel(
            currentPhoto,
            `photo ${selectedPhotoIndex + 1}`
          );
          const lightboxImageAlt =
            currentPhoto.altText || currentPhoto.title || 'Photo preview';
          const lightboxPrimaryCaption = currentPhoto.caption || currentPhoto.title;
          const lightboxUploaderLabel =
            currentPhoto.uploaderName &&
            (!lightboxPrimaryCaption ||
              !lightboxPrimaryCaption
                .toLowerCase()
                .includes(currentPhoto.uploaderName.toLowerCase()))
              ? `Shared by ${currentPhoto.uploaderName}`
              : undefined;

          return (
            <>
              {/* Position Counter Indicator */}
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="absolute top-4 left-4 z-10 px-3 py-1.5 rounded-full bg-stone-950/90 text-white text-sm font-medium tracking-wide"
                data-testid="lightbox-counter"
              >
                <span aria-hidden="true">
                  {selectedPhotoIndex + 1} / {visiblePhotos.length}
                </span>
                <span className="sr-only">
                  {`Photo ${selectedPhotoIndex + 1} of ${visiblePhotos.length}: ${lightboxAccessibleLabel}`}
                </span>
              </div>

              {/* Close Button */}
              <button
                ref={closeBtnRef}
                type="button"
                onClick={closeLightbox}
                className="absolute top-4 right-4 z-10 p-2 rounded-full bg-stone-950/90 text-white hover:bg-stone-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
                aria-label="Close photo preview"
                data-testid="lightbox-close-btn"
              >
                <Icon name="X" className="w-6 h-6" />
              </button>

              {/* High-Resolution Single Photo Download Button */}
              <a
                href={lightboxDownload.href}
                download={lightboxDownload.filename}
                onClick={(e) => e.stopPropagation()}
                aria-label={`Save ${lightboxAccessibleLabel}`}
                data-testid="lightbox-download-btn"
                className="absolute top-4 right-16 z-10 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-stone-950/90 text-white hover:bg-stone-900 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
              >
                <Icon name="Download" className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Save</span>
              </a>

              {/* Previous Navigation Button */}
              <button
                type="button"
                onClick={handlePrev}
                disabled={!hasMultiplePhotos}
                className="absolute left-2 sm:left-4 z-10 p-2 rounded-full bg-stone-950/90 text-white hover:bg-stone-900 disabled:opacity-30 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
                aria-label="Previous photo"
                data-testid="lightbox-prev-btn"
              >
                <Icon name="ChevronLeft" className="w-6 h-6" />
              </button>

              {/* Next Navigation Button */}
              <button
                type="button"
                onClick={handleNext}
                disabled={!hasMultiplePhotos}
                className="absolute right-2 sm:right-4 z-10 p-2 rounded-full bg-stone-950/90 text-white hover:bg-stone-900 disabled:opacity-30 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition"
                aria-label="Next photo"
                data-testid="lightbox-next-btn"
              >
                <Icon name="ChevronRight" className="w-6 h-6" />
              </button>

              <MediaImage
                src={currentPhoto.url}
                alt={lightboxImageAlt}
                width={1200}
                height={800}
                className="max-h-[calc(100vh-3rem)] max-w-full object-contain rounded-lg"
                data-testid="lightbox-image"
              />

              {lightboxPrimaryCaption && (
                <div
                  aria-hidden="true"
                  className="absolute bottom-4 left-1/2 -translate-x-1/2 text-center bg-stone-950/90 border border-white/10 px-4 py-2 rounded-2xl max-w-2xl max-h-28 overflow-y-auto pointer-events-auto shadow-lg"
                  data-testid="lightbox-caption"
                >
                  <p className="text-white text-sm font-medium break-words">
                    {lightboxPrimaryCaption}
                  </p>
                  {lightboxUploaderLabel && (
                    <p
                      className="text-stone-200 text-xs mt-0.5 truncate"
                      data-testid="lightbox-uploader"
                    >
                      {lightboxUploaderLabel}
                    </p>
                  )}
                </div>
              )}
            </>
          );
        })()}
      </Overlay>
    </div>
  );
}
