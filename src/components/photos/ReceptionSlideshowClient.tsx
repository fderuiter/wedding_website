/* eslint-disable @next/next/no-img-element */
'use client';

import { useState, useEffect, useCallback, useRef, useMemo, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { MainLandmark } from '@/components/ui/Layout';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { withBasePath } from '@/lib/basePath';
import { extractQrUrlOriginKey, resolveDualOriginQrUrls } from '@/utils/qrOrigin';
import { useOptionalDemo } from '@/components/demo/DemoContext';
import { SlideshowControlDock } from './SlideshowControlDock';
import { SlideshowQrOverlay } from './SlideshowQrOverlay';
import {
  getSlideshowOverlayOffsets,
  useCompactSlideshowViewport,
  type ControlRegion,
  type SlideshowDuration,
} from './slideshowLayout';

export interface SlideshowPhoto {
  id?: string;
  url: string;
  title?: string;
  altText?: string;
  caption?: string;
  uploaderName?: string;
  isGuestUpload?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

interface ReceptionSlideshowClientProps {
  initialPhotos?: (SlideshowPhoto | string)[];
  uploadUrl?: string;
  activeUploadUrl?: string;
  configuredUploadUrl?: string | null;
}

const getServerFalse = () => false;

interface PhotoFailureCooldown {
  retryAt: number;
  failureCount: number;
}

const PHOTO_ERROR_BACKOFF_MS = [10_000, 30_000, 60_000] as const;
const RECOVERY_POLL_BACKOFF_MS = [10_000, 20_000, 30_000] as const;

function normalizePhotos(items?: (SlideshowPhoto | string)[]): SlideshowPhoto[] {
  if (!items || items.length === 0) {
    return [];
  }
  return items
    .map((item, idx) => {
      if (typeof item === 'string') {
        return {
          id: `initial-${idx}`,
          url: item,
          title: `Wedding Photo ${idx + 1}`,
        };
      }
      return item;
    })
    .filter((p) => Boolean(p.url));
}

function extractCompactQrVersion(candidateUrl?: string | null): number | null {
  if (!candidateUrl || typeof atob !== 'function') return null;
  try {
    const queryIdx = candidateUrl.indexOf('?');
    if (queryIdx < 0) return null;
    const qrToken = new URLSearchParams(candidateUrl.slice(queryIdx + 1)).get('qr');
    if (!qrToken) return null;
    const dotIdx = qrToken.indexOf('.');
    if (dotIdx <= 0) return null;
    const base64 = qrToken.slice(0, dotIdx).replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const decoded = JSON.parse(atob(padded)) as { v?: unknown };
    return typeof decoded?.v === 'number' && Number.isInteger(decoded.v) ? decoded.v : null;
  } catch {
    return null;
  }
}

function sortSlidesByCreatedAtDesc(items: SlideshowPhoto[]): SlideshowPhoto[] {
  return items
    .map((photo, index) => {
      const ms = photo.createdAt ? Date.parse(photo.createdAt) : Number.NaN;
      return { photo, index, ms };
    })
    .sort((a, b) => {
      const aValid = Number.isFinite(a.ms);
      const bValid = Number.isFinite(b.ms);
      if (aValid && bValid && b.ms !== a.ms) {
        return b.ms - a.ms;
      }
      if (aValid !== bValid) {
        return aValid ? -1 : 1;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.photo);
}

export function ReceptionSlideshowClient({
  initialPhotos,
  uploadUrl,
  activeUploadUrl,
  configuredUploadUrl,
}: ReceptionSlideshowClientProps) {
  const demo = useOptionalDemo();
  const hasExpandedDemoToolbar = Boolean(demo?.isDemoMode && !demo.isToolbarCollapsed);
  const hasCollapsedDemoToolbar = Boolean(demo?.isDemoMode && demo.isToolbarCollapsed);
  const {
    controlsBottomClass,
    qrOverlayBottomClass,
    qrOverlayMaxHeightClass,
  } = getSlideshowOverlayOffsets({
    hasExpandedDemoToolbar,
    hasCollapsedDemoToolbar,
  });

  const prefersReducedMotion = useReducedMotion();
  const subscribeNoop = useCallback(() => () => {}, []);
  const isHydrated = useSyncExternalStore(subscribeNoop, () => true, getServerFalse);
  const isCompactViewport = useCompactSlideshowViewport();

  const [photos, setPhotos] = useState<SlideshowPhoto[]>(() => normalizePhotos(initialPhotos));
  const [failedCooldowns, setFailedCooldowns] = useState<Map<string, PhotoFailureCooldown>>(
    () => new Map()
  );
  const failedCooldownsRef = useRef<Map<string, PhotoFailureCooldown>>(new Map());
  const [cooldownNow, setCooldownNow] = useState<number>(0);
  const [hasPollingError, setHasPollingError] = useState<boolean>(false);
  const [retryAttempt, setRetryAttempt] = useState<number>(0);
  const [recoveryCycle, setRecoveryCycle] = useState<number>(0);
  const recoveryAttemptRef = useRef<number>(0);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const currentIndexRef = useRef(0);
  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

  const playablePhotos = useMemo(() => {
    if (failedCooldowns.size === 0) {
      return photos;
    }
    return photos.filter((photo) => {
      const cooldown = failedCooldowns.get(photo.url);
      return !cooldown || cooldown.retryAt <= cooldownNow;
    });
  }, [photos, failedCooldowns, cooldownNow]);

  const playableCount = playablePhotos.length;
  const isNetworkErrorState =
    playableCount === 0 && (failedCooldowns.size > 0 || hasPollingError);
  const isNetworkErrorStateRef = useRef<boolean>(false);
  useEffect(() => {
    isNetworkErrorStateRef.current = isNetworkErrorState;
  }, [isNetworkErrorState]);

  const [playbackOverride, setPlaybackOverride] = useState<boolean | null>(null);
  const [prevReducedMotion, setPrevReducedMotion] = useState(prefersReducedMotion);
  if (prevReducedMotion !== prefersReducedMotion) {
    setPrevReducedMotion(prefersReducedMotion);
    if (prefersReducedMotion) {
      setPlaybackOverride(false);
    }
  }
  const isPlaying = playbackOverride ?? (isHydrated ? !prefersReducedMotion : true);

  const [duration, setDuration] = useState<SlideshowDuration>(8);
  const [showQrCode, setShowQrCode] = useState(true);
  const [isQrExpandedOnCompact, setIsQrExpandedOnCompact] = useState(false);
  const [areControlsVisible, setAreControlsVisible] = useState(true);
  const [areShortcutsEnabled, setAreShortcutsEnabled] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isControlsFocused, setIsControlsFocused] = useState(false);
  const [isControlsHovered, setIsControlsHovered] = useState(false);

  const inactivityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isControlsFocusedRef = useRef(false);
  const hoveredRegionsRef = useRef<Set<ControlRegion>>(new Set());
  const lastTouchTimeRef = useRef(0);
  const wasPlayingRef = useRef(isPlaying);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const qrOverlayRef = useRef<HTMLElement | null>(null);

  const togglePlayback = useCallback(() => {
    setPlaybackOverride((prev) => {
      const current = prev ?? !prefersReducedMotion;
      return !current;
    });
  }, [prefersReducedMotion]);

  // Derive initial timestamp cursor from provided initial photos (preferring updatedAt over createdAt)
  const initialLatestTimestamp = useMemo(() => {
    if (!initialPhotos || !Array.isArray(initialPhotos)) return null;
    let maxMs = -Infinity;
    let maxIso: string | null = null;
    for (const item of initialPhotos) {
      if (typeof item !== 'string') {
        const cursorValue = item.updatedAt || item.createdAt;
        if (cursorValue) {
          const ms = new Date(cursorValue).getTime();
          if (!isNaN(ms) && ms > maxMs) {
            maxMs = ms;
            maxIso = cursorValue;
          }
        }
      }
    }
    return maxIso;
  }, [initialPhotos]);

  const latestTimestampRef = useRef<string | null>(initialLatestTimestamp);

  useEffect(() => {
    if (initialLatestTimestamp) {
      const currentMs = latestTimestampRef.current
        ? new Date(latestTimestampRef.current).getTime()
        : -Infinity;
      const initialMs = new Date(initialLatestTimestamp).getTime();
      if (initialMs > currentMs) {
        latestTimestampRef.current = initialLatestTimestamp;
      }
    }
  }, [initialLatestTimestamp]);

  const clientOrigin = useSyncExternalStore(
    subscribeNoop,
    () => (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : ''),
    () => ''
  );

  const propQrSourceKey = `${uploadUrl ?? ''}|${activeUploadUrl ?? ''}|${configuredUploadUrl ?? ''}`;
  const propTokenVersion = useMemo(
    () =>
      extractCompactQrVersion(activeUploadUrl) ??
      extractCompactQrVersion(uploadUrl) ??
      extractCompactQrVersion(configuredUploadUrl),
    [activeUploadUrl, configuredUploadUrl, uploadUrl]
  );
  const [polledQrState, setPolledQrState] = useState<{
    sourceKey: string;
    tokenVersion?: number;
    uploadUrl?: string;
    activeUploadUrl?: string;
    configuredUploadUrl?: string | null;
  } | null>(null);
  const [selectedOriginSource, setSelectedOriginSource] = useState<'active' | 'configured' | null>(
    null
  );

  const effectiveQrUrls =
    polledQrState && polledQrState.sourceKey === propQrSourceKey
      ? {
        uploadUrl: polledQrState.uploadUrl ?? uploadUrl,
        activeUploadUrl: polledQrState.activeUploadUrl ?? activeUploadUrl,
        configuredUploadUrl:
          polledQrState.configuredUploadUrl !== undefined
            ? polledQrState.configuredUploadUrl
            : configuredUploadUrl,
      }
      : {
        uploadUrl,
        activeUploadUrl,
        configuredUploadUrl,
      };

  const hasDualOriginContext = Boolean(
    effectiveQrUrls.activeUploadUrl || effectiveQrUrls.configuredUploadUrl
  );
  const effectiveOriginSource: 'active' | 'configured' =
    selectedOriginSource ?? (hasDualOriginContext ? 'active' : 'configured');

  // Resolve configured & active QR URLs via shared dual-origin helper, aligning activeUploadUrl with window.location.origin on mismatches
  const {
    resolvedConfiguredUrl,
    resolvedActiveUrl,
    configuredOrigin,
    activeOrigin,
    hasOriginMismatch,
  } = useMemo(
    () =>
      resolveDualOriginQrUrls({
        uploadUrl: effectiveQrUrls.uploadUrl,
        configuredUploadUrl: effectiveQrUrls.configuredUploadUrl,
        activeUploadUrl: effectiveQrUrls.activeUploadUrl,
        browserOrigin: clientOrigin,
      }),
    [
      clientOrigin,
      effectiveQrUrls.activeUploadUrl,
      effectiveQrUrls.configuredUploadUrl,
      effectiveQrUrls.uploadUrl,
    ]
  );

  const fallbackSlideshowUploadUrl = useMemo(() => {
    const photosPath = withBasePath('/photos?tab=guest');
    return clientOrigin ? `${clientOrigin}${photosPath}` : photosPath;
  }, [clientOrigin]);

  const resolvedUploadUrl =
    (hasOriginMismatch && effectiveOriginSource === 'configured'
      ? resolvedConfiguredUrl
      : resolvedActiveUrl) || fallbackSlideshowUploadUrl;

  // Helper to determine whether an element is an interactive control in the slideshow
  const isInteractiveControl = useCallback((node: Node | null): boolean => {
    if (!node || !(node instanceof Element)) return false;
    if (
      controlsRef.current?.contains(node) ||
      headerRef.current?.contains(node) ||
      qrOverlayRef.current?.contains(node)
    ) {
      return true;
    }
    if (
      containerRef.current?.contains(node) &&
      ((node as HTMLElement).isContentEditable ||
        node.closest(
          'button, a, input, select, textarea, [contenteditable="true"], [contenteditable=""], [tabindex]:not([tabindex="-1"])'
        ))
    ) {
      return true;
    }
    return false;
  }, []);

  const clearRecoveryTimer = useCallback(() => {
    if (recoveryTimerRef.current !== null) {
      clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
  }, []);

  const clearCooldowns = useCallback(() => {
    if (failedCooldownsRef.current.size > 0) {
      const empty = new Map<string, PhotoFailureCooldown>();
      failedCooldownsRef.current = empty;
      setFailedCooldowns(empty);
    }
    setCooldownNow(Date.now());
  }, []);

  // Record bounded exponential backoff (10s, 30s, capped at 60s) on image error without permanently deleting the photo
  const handlePhotoError = useCallback((failedUrl: string) => {
    const now = Date.now();
    const prevEntry = failedCooldownsRef.current.get(failedUrl);
    const failureCount = (prevEntry?.failureCount ?? 0) + 1;
    const backoffMs =
      PHOTO_ERROR_BACKOFF_MS[Math.min(failureCount - 1, PHOTO_ERROR_BACKOFF_MS.length - 1)]!;
    const nextMap = new Map(failedCooldownsRef.current);
    nextMap.set(failedUrl, {
      retryAt: now + backoffMs,
      failureCount,
    });
    failedCooldownsRef.current = nextMap;
    setCooldownNow(now);
    setFailedCooldowns(nextMap);
  }, []);

  // Clear per-URL cooldown and reset recovery error state when an image loads successfully
  const handlePhotoLoad = useCallback((loadedUrl: string) => {
    if (failedCooldownsRef.current.has(loadedUrl)) {
      const nextMap = new Map(failedCooldownsRef.current);
      nextMap.delete(loadedUrl);
      failedCooldownsRef.current = nextMap;
      setFailedCooldowns(nextMap);
    }
    recoveryAttemptRef.current = 0;
    setHasPollingError(false);
  }, []);

  // Activity detection for auto-hiding controls & cursor
  const handleUserActivity = useCallback(() => {
    setAreControlsVisible(true);
    if (inactivityTimerRef.current) {
      clearTimeout(inactivityTimerRef.current);
      inactivityTimerRef.current = null;
    }
    if (!isControlsFocusedRef.current && hoveredRegionsRef.current.size === 0) {
      inactivityTimerRef.current = setTimeout(() => {
        setAreControlsVisible(false);
      }, 3000);
    }
  }, []);

  const handleRegionEnter = useCallback(
    (region: ControlRegion, pointerType?: string) => {
      if (pointerType === 'touch') {
        lastTouchTimeRef.current = Date.now();
        return;
      }
      if (!pointerType && Date.now() - lastTouchTimeRef.current < 500) {
        return;
      }
      hoveredRegionsRef.current.add(region);
      setIsControlsHovered(true);
      handleUserActivity();
    },
    [handleUserActivity]
  );

  const handleRegionLeave = useCallback(
    (region: ControlRegion) => {
      if (hoveredRegionsRef.current.delete(region)) {
        const stillHovered = hoveredRegionsRef.current.size > 0;
        setIsControlsHovered(stillHovered);
        handleUserActivity();
      }
    },
    [handleUserActivity]
  );

  useEffect(() => {
    if (typeof document !== 'undefined' && isInteractiveControl(document.activeElement)) {
      isControlsFocusedRef.current = true;
    } else {
      inactivityTimerRef.current = setTimeout(() => {
        setAreControlsVisible(false);
      }, 3000);
    }

    const onActivity = () => handleUserActivity();
    const onTouchStart = () => {
      lastTouchTimeRef.current = Date.now();
      handleUserActivity();
    };

    const handleFocusIn = (e: FocusEvent) => {
      const target = e.target as Node | null;
      if (isInteractiveControl(target)) {
        isControlsFocusedRef.current = true;
        setIsControlsFocused(true);
        handleUserActivity();
      } else if (isControlsFocusedRef.current) {
        isControlsFocusedRef.current = false;
        setIsControlsFocused(false);
        handleUserActivity();
      }
    };

    const handleFocusOut = (e: FocusEvent) => {
      const nextTarget = e.relatedTarget as Node | null;
      if (!isInteractiveControl(nextTarget)) {
        isControlsFocusedRef.current = false;
        setIsControlsFocused(false);
        handleUserActivity();
      }
    };

    window.addEventListener('mousemove', onActivity);
    window.addEventListener('pointermove', onActivity);
    window.addEventListener('touchstart', onTouchStart);
    window.addEventListener('keydown', onActivity);
    window.addEventListener('focusin', handleFocusIn);
    window.addEventListener('focusout', handleFocusOut);

    return () => {
      if (inactivityTimerRef.current) {
        clearTimeout(inactivityTimerRef.current);
      }
      window.removeEventListener('mousemove', onActivity);
      window.removeEventListener('pointermove', onActivity);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('keydown', onActivity);
      window.removeEventListener('focusin', handleFocusIn);
      window.removeEventListener('focusout', handleFocusOut);
    };
  }, [handleUserActivity, isInteractiveControl]);

  useEffect(() => {
    if (isPlaying && !wasPlayingRef.current) {
      handleUserActivity();
    }
    wasPlayingRef.current = isPlaying;
  }, [isPlaying, handleUserActivity]);

  // Slideshow navigation handlers
  const goToNext = useCallback(() => {
    if (playableCount > 0) {
      setCurrentIndex((prev) => ((prev % playableCount) + 1) % playableCount);
    }
  }, [playableCount]);

  const goToPrev = useCallback(() => {
    if (playableCount > 0) {
      setCurrentIndex((prev) => ((prev % playableCount) - 1 + playableCount) % playableCount);
    }
  }, [playableCount]);

  // Automatic cycling timer based on duration (pauses when controls are focused or hovered)
  const shouldAutoAdvance = isPlaying && !isControlsFocused && !isControlsHovered;
  useEffect(() => {
    if (!shouldAutoAdvance || playableCount <= 1) return;

    const intervalMs = duration * 1000;
    const intervalTimer = setInterval(() => {
      goToNext();
    }, intervalMs);

    return () => clearInterval(intervalTimer);
  }, [shouldAutoAdvance, duration, playableCount, goToNext]);

  // Re-enable URLs whose individual cooldown has expired while other playable photos are cycling
  useEffect(() => {
    if (failedCooldowns.size === 0 || isNetworkErrorState) {
      return;
    }

    let earliestFutureRetryAt = Infinity;
    for (const entry of failedCooldowns.values()) {
      if (entry.retryAt > cooldownNow && entry.retryAt < earliestFutureRetryAt) {
        earliestFutureRetryAt = entry.retryAt;
      }
    }

    if (!Number.isFinite(earliestFutureRetryAt)) {
      return;
    }

    const delayMs = Math.max(0, earliestFutureRetryAt - Date.now());
    const timer = setTimeout(() => {
      setCooldownNow(Date.now());
    }, delayMs);

    return () => clearTimeout(timer);
  }, [failedCooldowns, cooldownNow, isNetworkErrorState]);

  const lastEtagRef = useRef<string | null>(null);
  const isPollingRef = useRef<boolean>(false);

  // Periodic polling for approved public photos (every 30 seconds while visible, even when visual cycling is paused)
  const pollPublicPhotos = useCallback(async (options?: { forceFullSync?: boolean }) => {
    if (isPollingRef.current) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }

    const forceFullSync = Boolean(options?.forceFullSync);
    isPollingRef.current = true;
    try {
      const cursor = forceFullSync ? null : latestTimestampRef.current;
      const endpoint = cursor ? `/api/photos?since=${encodeURIComponent(cursor)}` : '/api/photos';
      const targetUrl = withBasePath(endpoint);
      const etag = !forceFullSync && cursor ? lastEtagRef.current : null;
      const response = etag
        ? await fetch(targetUrl, { headers: { 'If-None-Match': etag } })
        : await fetch(targetUrl);
      const responseEtag = response.headers?.get?.('etag');
      if (response.status === 304) {
        if (responseEtag) {
          lastEtagRef.current = responseEtag;
        }
        setHasPollingError(false);
        return;
      }
      if (!response.ok) {
        setHasPollingError(true);
        return;
      }
      setHasPollingError(false);
      if (responseEtag) {
        lastEtagRef.current = responseEtag;
      }

      const rawPayload = await response.json();
      const data =
        rawPayload &&
        typeof rawPayload === 'object' &&
        'data' in rawPayload &&
        rawPayload.data &&
        typeof rawPayload.data === 'object' &&
        !Array.isArray(rawPayload.data)
          ? (rawPayload.data as Record<string, unknown>)
          : rawPayload;
      if (
        typeof data?.uploadUrl === 'string' ||
        typeof data?.activeUploadUrl === 'string' ||
        data?.configuredUploadUrl !== undefined
      ) {
        const nextTokenVersion =
          typeof data.tokenVersion === 'number' && Number.isInteger(data.tokenVersion)
            ? data.tokenVersion
            : undefined;
        setPolledQrState((prev) => {
          const activePrev = prev && prev.sourceKey === propQrSourceKey ? prev : null;
          const currentVersion = activePrev?.tokenVersion ?? propTokenVersion ?? undefined;
          const currentUploadUrl = activePrev?.uploadUrl ?? uploadUrl;
          const currentActiveUploadUrl = activePrev?.activeUploadUrl ?? activeUploadUrl;
          const currentConfiguredUploadUrl =
            activePrev?.configuredUploadUrl !== undefined
              ? activePrev.configuredUploadUrl
              : configuredUploadUrl;
          const nextUploadUrl =
            typeof data.uploadUrl === 'string' ? data.uploadUrl : currentUploadUrl;
          const nextActiveUploadUrl =
            typeof data.activeUploadUrl === 'string'
              ? data.activeUploadUrl
              : currentActiveUploadUrl;
          const nextConfiguredUploadUrl =
            data.configuredUploadUrl === null || typeof data.configuredUploadUrl === 'string'
              ? data.configuredUploadUrl
              : currentConfiguredUploadUrl;

          const urlsStructureChanged =
            extractQrUrlOriginKey(nextUploadUrl) !== extractQrUrlOriginKey(currentUploadUrl) ||
            extractQrUrlOriginKey(nextActiveUploadUrl) !==
              extractQrUrlOriginKey(currentActiveUploadUrl) ||
            extractQrUrlOriginKey(nextConfiguredUploadUrl) !==
              extractQrUrlOriginKey(currentConfiguredUploadUrl);

          if (
            nextTokenVersion !== undefined &&
            currentVersion !== undefined &&
            nextTokenVersion === currentVersion &&
            !urlsStructureChanged
          ) {
            return prev;
          }
          if (
            activePrev &&
            activePrev.tokenVersion === nextTokenVersion &&
            activePrev.uploadUrl === nextUploadUrl &&
            activePrev.activeUploadUrl === nextActiveUploadUrl &&
            activePrev.configuredUploadUrl === nextConfiguredUploadUrl
          ) {
            return prev;
          }
          return {
            sourceKey: propQrSourceKey,
            tokenVersion: nextTokenVersion,
            uploadUrl: nextUploadUrl,
            activeUploadUrl: nextActiveUploadUrl,
            configuredUploadUrl: nextConfiguredUploadUrl,
          };
        });
      }
      const polledPhotos: SlideshowPhoto[] = Array.isArray(data?.photos) ? data.photos : [];
      const activeIdSet: Set<string> | null = Array.isArray(data?.activeIds)
        ? new Set(
          (data.activeIds as unknown[]).filter((id): id is string => typeof id === 'string')
        )
        : null;

      if (polledPhotos.length > 0) {
        for (const p of polledPhotos) {
          const cursorValue = p.updatedAt || p.createdAt;
          if (cursorValue) {
            const ms = new Date(cursorValue).getTime();
            if (!isNaN(ms)) {
              const currentMs = latestTimestampRef.current
                ? new Date(latestTimestampRef.current).getTime()
                : -Infinity;
              if (ms > currentMs) {
                latestTimestampRef.current = cursorValue;
              }
            }
          }
        }
      }

      if (polledPhotos.length > 0 || activeIdSet !== null) {
        const mapPolledSlide = (p: SlideshowPhoto): SlideshowPhoto => {
          const caption = p.caption?.trim() || undefined;
          const uploaderName = p.uploaderName?.trim() || undefined;
          const explicitTitle = p.title?.trim() || undefined;
          const explicitAltText = p.altText?.trim() || undefined;
          const resolvedTitle =
            explicitTitle ||
            caption ||
            (uploaderName ? `Photo by ${uploaderName}` : undefined);
          return {
            id: p.id,
            url: p.url,
            ...(resolvedTitle ? { title: resolvedTitle } : {}),
            altText: explicitAltText || caption || explicitTitle,
            ...(caption ? { caption } : {}),
            ...(uploaderName ? { uploaderName } : {}),
            isGuestUpload: Boolean(p.isGuestUpload),
            createdAt: p.createdAt,
            ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
          };
        };

        setPhotos((prev) => {
          let didEvict = false;
          const retainedPrev =
            activeIdSet !== null
              ? prev.filter((existing) => {
                if (!existing.id || existing.id.startsWith('initial-')) {
                  return true;
                }
                const keep = activeIdSet.has(existing.id);
                if (!keep) {
                  didEvict = true;
                }
                return keep;
              })
              : prev;

          const incomingById = new Map<string, SlideshowPhoto>();
          const incomingByUrl = new Map<string, SlideshowPhoto>();

          for (const raw of polledPhotos) {
            if (!raw?.url) {
              continue;
            }
            if (activeIdSet !== null && raw.id && !activeIdSet.has(raw.id)) {
              continue;
            }
            const normalized = mapPolledSlide(raw);
            if (normalized.id) {
              incomingById.set(normalized.id, normalized);
            }
            incomingByUrl.set(normalized.url, normalized);
          }

          let didUpdateExisting = false;
          const refreshedPrev = retainedPrev.map((existing) => {
            const updated =
              (existing.id ? incomingById.get(existing.id) : undefined) ||
              incomingByUrl.get(existing.url);
            if (!updated) {
              return existing;
            }
            didUpdateExisting = true;
            return {
              ...existing,
              ...updated,
              caption: updated.caption,
              uploaderName: updated.uploaderName,
            };
          });

          const existingIds = new Set(
            refreshedPrev.map((p) => p.id).filter((id): id is string => Boolean(id))
          );
          const existingUrls = new Set(refreshedPrev.map((p) => p.url));

          const newPhotos: SlideshowPhoto[] = polledPhotos
            .filter(
              (p) =>
                p?.url &&
                (!activeIdSet || !p.id || activeIdSet.has(p.id)) &&
                (!p.id || !existingIds.has(p.id)) &&
                !existingUrls.has(p.url)
            )
            .map(mapPolledSlide);

          if (didEvict || didUpdateExisting || newPhotos.length > 0) {
            const now = Date.now();
            const isPlayableAt = (url: string) => {
              const cooldown = failedCooldownsRef.current.get(url);
              return !cooldown || cooldown.retryAt <= now;
            };
            const prevPlayable = prev.filter((slide) => isPlayableAt(slide.url));
            const activeSlide =
              prevPlayable.length > 0
                ? prevPlayable[currentIndexRef.current % prevPlayable.length] ?? prevPlayable[0]
                : undefined;
            const nextList = sortSlidesByCreatedAtDesc([...refreshedPrev, ...newPhotos]);
            const nextPlayable = nextList.filter((slide) => isPlayableAt(slide.url));
            setCurrentIndex((prevIdx) => {
              if (nextPlayable.length === 0) {
                return 0;
              }
              if (activeSlide) {
                const anchoredIndex = activeSlide.id
                  ? nextPlayable.findIndex((slide) => slide.id === activeSlide.id)
                  : nextPlayable.findIndex((slide) => slide.url === activeSlide.url);
                if (anchoredIndex >= 0) {
                  return anchoredIndex;
                }
              }
              return Math.min(prevIdx, nextPlayable.length - 1);
            });
            return nextList;
          }
          return prev;
        });
      }
    } catch (err) {
      // Network disconnection or failure handled gracefully without crashing
      setHasPollingError(true);
      console.warn('Unable to fetch latest photos from API, continuing with cached photos:', err);
    } finally {
      isPollingRef.current = false;
    }
  }, [
    activeUploadUrl,
    configuredUploadUrl,
    propQrSourceKey,
    propTokenVersion,
    uploadUrl,
  ]);

  const triggerRecoverySync = useCallback(
    async (options?: { resetBackoff?: boolean }) => {
      clearRecoveryTimer();
      if (options?.resetBackoff) {
        recoveryAttemptRef.current = 0;
      }
      clearCooldowns();
      setRetryAttempt((prev) => prev + 1);
      await pollPublicPhotos({ forceFullSync: true });
      if (isNetworkErrorStateRef.current) {
        setRecoveryCycle((prev) => prev + 1);
      }
    },
    [clearCooldowns, clearRecoveryTimer, pollPublicPhotos]
  );

  const handleManualRetry = useCallback(() => {
    void triggerRecoverySync({ resetBackoff: true });
  }, [triggerRecoverySync]);

  // Schedule a single bounded recovery backoff timer (10s, 20s, 30s) when zero playable photos remain
  useEffect(() => {
    clearRecoveryTimer();
    if (!isNetworkErrorState) {
      return;
    }

    const delayMs =
      RECOVERY_POLL_BACKOFF_MS[
        Math.min(recoveryAttemptRef.current, RECOVERY_POLL_BACKOFF_MS.length - 1)
      ]!;

    recoveryTimerRef.current = setTimeout(() => {
      recoveryTimerRef.current = null;
      recoveryAttemptRef.current += 1;
      void triggerRecoverySync();
    }, delayMs);

    return () => {
      clearRecoveryTimer();
    };
  }, [isNetworkErrorState, recoveryCycle, clearRecoveryTimer, triggerRecoverySync]);

  // Recover immediately when browser connectivity returns
  useEffect(() => {
    const handleOnline = () => {
      const needsImageRetry =
        failedCooldownsRef.current.size > 0 || isNetworkErrorStateRef.current;
      clearRecoveryTimer();
      recoveryAttemptRef.current = 0;
      clearCooldowns();
      if (needsImageRetry) {
        setRetryAttempt((prev) => prev + 1);
      }
      void pollPublicPhotos({ forceFullSync: true });
    };

    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [clearCooldowns, clearRecoveryTimer, pollPublicPhotos]);

  useEffect(() => {
    // 30 seconds background polling while visible to conserve server resources
    let pollInterval: ReturnType<typeof setInterval> | null = null;

    const resetPollInterval = () => {
      if (pollInterval !== null) {
        clearInterval(pollInterval);
      }
      pollInterval = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
        if (isNetworkErrorStateRef.current) {
          return;
        }
        void pollPublicPhotos();
      }, 30000);
    };

    const handleVisibilityChange = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
        return;
      }
      void pollPublicPhotos({ forceFullSync: isNetworkErrorStateRef.current });
      resetPollInterval();
    };

    resetPollInterval();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      if (pollInterval !== null) {
        clearInterval(pollInterval);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [pollPublicPhotos]);

  // Fullscreen support
  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        if (document.documentElement.requestFullscreen) {
          await document.documentElement.requestFullscreen();
          setIsFullscreen(true);
        }
      } else {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
          setIsFullscreen(false);
        }
      }
    } catch (err) {
      console.warn('Fullscreen request failed:', err);
    }
  }, []);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const clearQrControlInteraction = useCallback(() => {
    hoveredRegionsRef.current.delete('qr');
    setIsControlsHovered(hoveredRegionsRef.current.size > 0);
    if (
      typeof document !== 'undefined' &&
      qrOverlayRef.current?.contains(document.activeElement)
    ) {
      const qrToggleBtn = controlsRef.current?.querySelector<HTMLButtonElement>(
        '[data-testid="slideshow-qr-toggle-btn"]'
      );
      if (qrToggleBtn) {
        qrToggleBtn.focus();
      } else {
        isControlsFocusedRef.current = false;
        setIsControlsFocused(false);
      }
      handleUserActivity();
    }
  }, [handleUserActivity]);

  const handleDismissQrOverlay = useCallback(() => {
    clearQrControlInteraction();
    setShowQrCode(false);
    setIsQrExpandedOnCompact(false);
  }, [clearQrControlInteraction]);

  const handleToggleQrOverlay = useCallback(() => {
    setShowQrCode((prev) => {
      const next = !prev;
      if (!next) {
        clearQrControlInteraction();
        setIsQrExpandedOnCompact(false);
      }
      return next;
    });
  }, [clearQrControlInteraction]);

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      const target = e.target instanceof Element ? e.target : null;
      const isEditableOrInput = Boolean(
        target &&
          ((target as HTMLElement).isContentEditable ||
            target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'))
      );

      // Don't trigger shortcuts if focus is inside an input or editable field
      if (isEditableOrInput) {
        return;
      }

      const isInteractiveTarget = Boolean(
        target &&
          (isInteractiveControl(target) ||
            target.closest('button, a, [role="button"], [role="link"]'))
      );

      if (e.key === 'Escape' && showQrCode) {
        handleDismissQrOverlay();
      } else if (areShortcutsEnabled && !isInteractiveTarget) {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          goToNext();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          goToPrev();
        } else if (e.key === ' ' || e.key === 'Space' || e.code === 'Space') {
          e.preventDefault();
          togglePlayback();
        } else if (e.key === 'f' || e.key === 'F') {
          e.preventDefault();
          toggleFullscreen();
        } else if (e.key === 'q' || e.key === 'Q') {
          e.preventDefault();
          handleToggleQrOverlay();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    areShortcutsEnabled,
    goToNext,
    goToPrev,
    handleDismissQrOverlay,
    handleToggleQrOverlay,
    isInteractiveControl,
    showQrCode,
    toggleFullscreen,
    togglePlayback,
  ]);

  const safeIndex = playableCount > 0 ? currentIndex % playableCount : 0;
  const activePhoto = playableCount > 0 ? (playablePhotos[safeIndex] || playablePhotos[0]) : null;
  const activeHeadline =
    activePhoto?.caption ||
    activePhoto?.title ||
    (activePhoto?.uploaderName ? `Photo by ${activePhoto.uploaderName}` : undefined);
  const activeAttribution =
    activePhoto?.uploaderName && activeHeadline !== `Photo by ${activePhoto.uploaderName}`
      ? `Shared by ${activePhoto.uploaderName}`
      : undefined;
  const shouldShowControls = areControlsVisible || !isPlaying;
  const isQrRenderedAsChip = isCompactViewport && !isQrExpandedOnCompact;

  return (
    <div
      ref={containerRef}
      className={`fixed inset-0 z-50 bg-stone-950 text-white overflow-hidden flex flex-col justify-between select-none ${
        shouldShowControls ? 'cursor-default' : 'cursor-none'
      }`}
      data-testid="slideshow-container"
    >
      {/* Ambient Blurred Background of Current Photo */}
      {activePhoto && (
        <div
          className="absolute inset-0 bg-cover bg-center filter blur-3xl opacity-25 scale-110 pointer-events-none transition-all duration-1000 ease-in-out motion-reduce:transition-none"
          style={{ backgroundImage: `url(${withBasePath(activePhoto.url)})` }}
          aria-hidden="true"
        />
      )}

      {/* Subtle Vignette Gradient Overlay */}
      <div
        className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/60 pointer-events-none"
        aria-hidden="true"
      />

      <MainLandmark
        aria-label="Live Wedding Reception Slideshow"
        className="relative z-10 flex-1 flex flex-col justify-between min-h-0"
      >
        {/* Screen reader live update announcement */}
        <div
          className="sr-only"
          aria-live={isPlaying ? 'off' : 'polite'}
          aria-atomic="true"
          data-testid="slideshow-live-region"
        >
          {activePhoto
            ? `Photo ${safeIndex + 1} of ${playableCount}: ${activeHeadline || 'Wedding Photo'}${activeAttribution ? ` (${activeAttribution})` : ''}`
            : isNetworkErrorState
              ? 'Connection interrupted. Photos will resume automatically when the connection returns.'
              : 'Photo 0 of 0: Wedding Photo'}
        </div>

        {/* Top Header Information Overlay */}
        <div
          ref={headerRef}
          onMouseEnter={() => handleRegionEnter('header')}
          onMouseLeave={() => handleRegionLeave('header')}
          onPointerEnter={(e) => handleRegionEnter('header', e.pointerType)}
          onPointerLeave={() => handleRegionLeave('header')}
          className={`relative z-30 flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 sm:px-6 sm:py-4 transition-opacity duration-500 motion-reduce:transition-none focus-within:opacity-100 focus-within:pointer-events-auto ${
            shouldShowControls ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
          data-testid="slideshow-top-header"
        >
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <Link
              href="/photos"
              className="shrink-0 inline-flex items-center gap-1.5 min-h-8 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/15 text-xs sm:text-sm font-medium text-white transition focus:outline-none focus:ring-2 focus:ring-white"
              aria-label="Exit slideshow and return to photos gallery"
              data-testid="slideshow-back-link"
            >
              <svg
                className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
              Gallery
            </Link>
            <h1 className="min-w-0 text-[11px] sm:text-xs uppercase tracking-wider font-semibold text-stone-200 drop-shadow-md truncate">
              Live Reception Slideshow
            </h1>
          </div>

          <div className="shrink-0 flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-full bg-black/50 backdrop-blur-md border border-white/10 text-xs font-medium text-stone-200 tabular-nums">
            <span>{playableCount > 0 ? safeIndex + 1 : 0}</span>
            <span className="text-stone-300">/</span>
            <span>{playableCount}</span>
          </div>
        </div>

        {/* Main Active Photo Presentation Stage */}
        <div
          className="relative z-10 flex-1 min-h-0 flex flex-col items-center justify-center px-3 py-1 sm:p-4 md:p-8 pb-28 md:pb-24"
          data-testid="slideshow-stage"
        >
          {activePhoto ? (
            <div className="relative max-w-full max-h-full min-h-0 flex flex-col items-center justify-center">
              <img
                key={`${activePhoto.url}::${retryAttempt}`}
                src={withBasePath(activePhoto.url)}
                alt={activePhoto.altText || activePhoto.title || `Reception photo ${safeIndex + 1}`}
                className="max-h-[calc(100vh-11rem)] md:max-h-[72vh] max-w-[90vw] object-contain rounded-2xl shadow-2xl transition-opacity duration-700 ease-in-out motion-reduce:transition-none"
                data-testid="slideshow-image"
                onLoad={() => handlePhotoLoad(activePhoto.url)}
                onError={() => handlePhotoError(activePhoto.url)}
              />
              {activeHeadline && (
                <div className="mt-2 sm:mt-3 px-3.5 sm:px-4 py-1.5 rounded-2xl bg-black/75 backdrop-blur-md border border-white/10 text-center max-w-2xl">
                  <p
                    className="text-xs sm:text-sm md:text-base font-medium text-stone-100 drop-shadow line-clamp-2"
                    data-testid="slideshow-photo-title"
                  >
                    {activeHeadline}
                  </p>
                  {activeAttribution && (
                    <p
                      className="text-[11px] sm:text-xs md:text-sm text-stone-300 mt-0.5"
                      data-testid="slideshow-photo-attribution"
                    >
                      {activeAttribution}
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : isNetworkErrorState ? (
            <div
              role="status"
              data-testid="slideshow-network-error"
              className="w-full max-w-md rounded-2xl border border-white/15 bg-stone-900/80 backdrop-blur-xl px-6 py-8 sm:px-10 sm:py-10 flex flex-col items-center text-center shadow-2xl"
            >
              <div
                className="w-14 h-14 rounded-full bg-stone-800/80 border border-white/10 flex items-center justify-center mb-5"
                aria-hidden="true"
              >
                <svg
                  className="w-6 h-6 text-stone-300"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={1.75}
                    d="M3 3l18 18M8.53 8.53A6 6 0 0112 7.5c1.73 0 3.3.73 4.4 1.9M5.11 5.11A10.94 10.94 0 0112 3c3.04 0 5.79 1.23 7.78 3.22M1.42 9A15.91 15.91 0 015.1 6.1M16.72 11.06c.48.3.93.66 1.33 1.07M8.53 16.11a6 6 0 016.95 0M12 20h.01"
                  />
                </svg>
              </div>
              <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-white mb-2.5">
                Connection interrupted
              </h2>
              <p className="text-xs sm:text-sm text-stone-300 max-w-xs mb-7">
                Photos will resume automatically when the connection returns.
              </p>
              <button
                type="button"
                onClick={handleManualRetry}
                data-testid="slideshow-retry-btn"
                className="cursor-pointer inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-full bg-white text-stone-900 text-sm font-medium hover:bg-stone-200 active:scale-95 transition focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-stone-900 focus:ring-white shadow-md"
              >
                <svg
                  className="w-4 h-4 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                  />
                </svg>
                <span>Retry now</span>
              </button>
            </div>
          ) : (
            <div
              data-testid="slideshow-empty-state"
              className="max-w-md rounded-2xl border border-white/15 bg-stone-900/80 backdrop-blur-md p-6 sm:p-8 text-center space-y-2 sm:space-y-3 shadow-2xl"
            >
              <h2 className="text-lg sm:text-xl font-bold text-white">No photos published yet</h2>
              <p className="text-xs sm:text-sm text-stone-300">
                Approved guest uploads and published gallery photos will appear here automatically.
              </p>
            </div>
          )}
        </div>

        <SlideshowControlDock
          ref={controlsRef}
          controlsBottomClass={controlsBottomClass}
          shouldShowControls={shouldShowControls}
          isPlaying={isPlaying}
          isFullscreen={isFullscreen}
          duration={duration}
          showQrCode={showQrCode}
          areShortcutsEnabled={areShortcutsEnabled}
          onTogglePlayback={togglePlayback}
          onPrev={goToPrev}
          onNext={goToNext}
          onToggleFullscreen={toggleFullscreen}
          onSelectDuration={setDuration}
          onToggleQrOverlay={handleToggleQrOverlay}
          onToggleShortcuts={() => setAreShortcutsEnabled((prev) => !prev)}
          onRegionEnter={handleRegionEnter}
          onRegionLeave={handleRegionLeave}
        />
      </MainLandmark>

      {showQrCode && (
        <SlideshowQrOverlay
          ref={qrOverlayRef}
          isRenderedAsChip={isQrRenderedAsChip}
          isCompactViewport={isCompactViewport}
          qrOverlayBottomClass={qrOverlayBottomClass}
          qrOverlayMaxHeightClass={qrOverlayMaxHeightClass}
          resolvedUploadUrl={resolvedUploadUrl}
          hasOriginMismatch={hasOriginMismatch}
          selectedOriginSource={effectiveOriginSource}
          activeOrigin={activeOrigin}
          configuredOrigin={configuredOrigin}
          onSelectOriginSource={setSelectedOriginSource}
          onExpandChip={() => setIsQrExpandedOnCompact(true)}
          onDismiss={handleDismissQrOverlay}
          onRegionEnter={handleRegionEnter}
          onRegionLeave={handleRegionLeave}
        />
      )}
    </div>
  );
}
