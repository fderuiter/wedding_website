'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';

import { type ThemeLighting, useTheme } from '@/components/ThemeProvider';
import { useEffectiveDemoSiteConfig, useOptionalDemo } from '@/components/demo/DemoContext';
import {
  resolveHeart2DSceneStyle,
  SculptedHeartSvg,
  ThemedHeartBackdrop,
} from '@/components/heart/ThemedHeartArtwork';
import { Button, BUTTON_DEFAULT_STYLE, getButtonClassName } from '@/components/ui/Button';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { withBasePath } from '@/lib/basePath';
import {
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  stripAll3DThemeTokens,
} from '@/lib/scene3dRuntime';
import {
  DEFAULT_SCENE_3D,
  resolveScene3DConfig,
  stripPresetDefaultScenePresetsFromConfig,
  type Scene3DAnimationId,
  type Scene3DAssetId,
  type Scene3DBackdropId,
  type Scene3DLightingId,
  type ThemeScene3D,
} from '@/lib/theme/scene3d';
import { SCENE_3D_ANIMATION_METADATA } from '@/lib/theme/scene3dPresets';
import { getPresetTokens, type ThemePreset } from '@/lib/theme/presets';
import type { HeartSceneHandle, PerformanceTier } from './components/HeartScene';
import { AssetFallbackSvg } from './components/AssetFallbackSvg';
import { SceneControlPad } from './components/SceneControlPad';
import { BACKDROP_REGISTRY, formatAssetTitle, getAssetMetadata } from './registry';

const HEART_MOVE_STEP_PX = 20;

const HeartScene = dynamic(() => import('./components/HeartScene'), {
  ssr: false,
  loading: () => null,
});

const SceneCustomizerDrawer = dynamic(
  () => import('./components/SceneCustomizerDrawer').then((mod) => mod.SceneCustomizerDrawer),
  {
    ssr: false,
    loading: () => null,
  },
);

type TestableWindow = Window & {
  __mockWebGLSupport?: boolean;
};

type NavigatorWithDeviceMemory = Navigator & {
  deviceMemory?: number;
};

const MOBILE_VIEWPORT_BREAKPOINT = 768;
const LOW_TIER_MAX_DEVICE_MEMORY_GB = 2;
const MEDIUM_TIER_MAX_DEVICE_MEMORY_GB = 4;
const LOW_TIER_MAX_HARDWARE_CONCURRENCY = 2;
const MEDIUM_TIER_MAX_HARDWARE_CONCURRENCY = 3;

export function resolveInitialPerformanceTier(): PerformanceTier {
  if (typeof window === 'undefined') {
    return 'high';
  }

  const nav = typeof navigator !== 'undefined' ? (navigator as NavigatorWithDeviceMemory) : undefined;
  const deviceMemory =
    typeof nav?.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory) && nav.deviceMemory > 0
      ? nav.deviceMemory
      : undefined;
  const hardwareConcurrency =
    typeof nav?.hardwareConcurrency === 'number' &&
    Number.isFinite(nav.hardwareConcurrency) &&
    nav.hardwareConcurrency > 0
      ? nav.hardwareConcurrency
      : undefined;

  if (
    (deviceMemory !== undefined && deviceMemory <= LOW_TIER_MAX_DEVICE_MEMORY_GB) ||
    (hardwareConcurrency !== undefined && hardwareConcurrency <= LOW_TIER_MAX_HARDWARE_CONCURRENCY)
  ) {
    return 'low';
  }

  const isNarrowViewport =
    typeof window.innerWidth === 'number' &&
    window.innerWidth > 0 &&
    window.innerWidth < MOBILE_VIEWPORT_BREAKPOINT;

  let isCoarsePointer = false;
  if (typeof window.matchMedia === 'function') {
    try {
      isCoarsePointer = Boolean(window.matchMedia('(pointer: coarse)')?.matches);
    } catch {
      isCoarsePointer = false;
    }
  }

  if (
    isNarrowViewport ||
    isCoarsePointer ||
    (deviceMemory !== undefined && deviceMemory <= MEDIUM_TIER_MAX_DEVICE_MEMORY_GB) ||
    (hardwareConcurrency !== undefined && hardwareConcurrency <= MEDIUM_TIER_MAX_HARDWARE_CONCURRENCY)
  ) {
    return 'medium';
  }

  return 'high';
}

let cachedWebGL2Support: boolean | null = null;

const subscribeToWebGLSupport = () => () => {};
const getServerWebGLSnapshot = (): boolean | null => null;

function subscribeToEmbeddedPreview(onStoreChange: () => void) {
  if (typeof window === 'undefined') {
    return () => {};
  }
  window.addEventListener('popstate', onStoreChange);
  return () => {
    window.removeEventListener('popstate', onStoreChange);
  };
}

function getClientEmbeddedPreviewSnapshot(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    if (window !== window.parent) {
      return true;
    }
  } catch {
    return true;
  }
  return new URLSearchParams(window.location.search).get('preview') === 'true';
}

export function isWebGLAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  if (process.env.NODE_ENV === 'test') {
    const testWindow = window as TestableWindow;
    if (testWindow.__mockWebGLSupport !== undefined) {
      return Boolean(testWindow.__mockWebGLSupport);
    }
    if (!('WebGL2RenderingContext' in window)) {
      return true;
    }
  } else if (cachedWebGL2Support !== null) {
    return cachedWebGL2Support;
  }

  try {
    const canvas = document.createElement('canvas');
    const gl = window.WebGL2RenderingContext ? canvas.getContext('webgl2') : null;
    const supported = Boolean(gl);
    if (gl && typeof gl.getExtension === 'function') {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    if (process.env.NODE_ENV !== 'test') {
      cachedWebGL2Support = supported;
    }
    return supported;
  } catch {
    if (process.env.NODE_ENV !== 'test') {
      cachedWebGL2Support = false;
    }
    return false;
  }
}

function WebGLFallback({
  partner1Name,
  partner2Name,
  brideName,
  groomName,
  primaryColor,
  secondaryColor,
  accentColor,
  assetPreset = 'extruded-heart',
  animationPreset = 'classic-spin',
  backdropPreset = 'starlight-noir',
  themePreset,
  lighting,
  metalness,
  roughness,
  glowFilter,
  isPaused = false,
  position,
  onPositionChange,
  onMoveStep,
}: {
  partner1Name?: string;
  partner2Name?: string;
  brideName?: string;
  groomName?: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  assetPreset?: Scene3DAssetId;
  animationPreset?: Scene3DAnimationId;
  backdropPreset?: Scene3DBackdropId;
  themePreset?: ThemePreset | string;
  lighting?: Partial<ThemeLighting>;
  metalness?: number;
  roughness?: number;
  glowFilter?: string;
  isPaused?: boolean;
  position: { x: number; y: number };
  onPositionChange: (next: { x: number; y: number }) => void;
  onMoveStep: (dx: number, dy: number, directionLabel: string) => void;
}) {
  const theme = useTheme();
  const isMotionPaused = isPaused || animationPreset === 'still-monument';
  const asset = getAssetMetadata(assetPreset);
  const assetTitle = formatAssetTitle(asset);
  const backdrop = BACKDROP_REGISTRY[backdropPreset] ?? BACKDROP_REGISTRY['starlight-noir'];
  const p1 = (partner1Name || brideName || '').trim();
  const p2 = (partner2Name || groomName || '').trim();
  const namesLabel = p1 && p2 ? `${p1} and ${p2}` : p1 || p2;
  const heartAriaLabel = namesLabel
    ? `Interactive 2D ${assetTitle}: ${namesLabel}. Use arrow keys to move, or drag with mouse/touch.`
    : `Interactive 2D ${assetTitle}. Use arrow keys to move, or drag with mouse/touch.`;

  const sceneStyle = resolveHeart2DSceneStyle({
    themePreset: themePreset ?? theme.themePreset,
    primaryColor: primaryColor || theme.themePrimary,
    secondaryColor: secondaryColor || theme.themeSecondary,
    accentColor: accentColor || theme.themeAccent,
    lighting: lighting ?? theme.lighting,
    metalness: metalness ?? theme.metalness,
    roughness: roughness ?? theme.roughness,
    glowFilter: glowFilter ?? theme.glowFilter,
  });
  const [isDragging, setIsDragging] = useState(false);
  const dragStart = useRef({ x: 0, y: 0 });
  const positionStart = useRef({ x: 0, y: 0 });

  const getEventCoordinates = (e: React.PointerEvent) => {
    if (typeof e.clientX === 'number' && !isNaN(e.clientX)) {
      return { x: e.clientX, y: e.clientY };
    }
    const native = e.nativeEvent;
    if (native) {
      if (typeof native.clientX === 'number' && !isNaN(native.clientX)) {
        return { x: native.clientX, y: native.clientY };
      }
    }
    return { x: 0, y: 0 };
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    setIsDragging(true);
    const coords = getEventCoordinates(e);
    dragStart.current = { x: coords.x, y: coords.y };
    positionStart.current = { ...position };
    if (typeof e.currentTarget.setPointerCapture === 'function') {
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDragging) return;
    const coords = getEventCoordinates(e);
    const dx = coords.x - dragStart.current.x;
    const dy = coords.y - dragStart.current.y;
    onPositionChange({
      x: positionStart.current.x + dx,
      y: positionStart.current.y + dy,
    });
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    setIsDragging(false);
    if (typeof e.currentTarget.releasePointerCapture === 'function') {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      onMoveStep(0, 1, 'Moved up');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      onMoveStep(0, -1, 'Moved down');
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onMoveStep(-1, 0, 'Moved left');
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onMoveStep(1, 0, 'Moved right');
    }
  };

  return (
    <div
      data-testid="webgl-fallback-scene"
      data-backdrop-preset={backdrop.id}
      data-theme-preset={sceneStyle.preset}
      data-ambient-intensity={String(sceneStyle.ambientIntensity)}
      data-directional-intensity={String(sceneStyle.directionalIntensity)}
      data-metalness={String(sceneStyle.metalness)}
      data-roughness={String(sceneStyle.roughness)}
      className="flex items-center justify-center h-full w-full relative overflow-hidden text-white"
      style={{
        background:
          backdrop.backgroundStyle.replace(/,\s*#[0-9a-fA-F]{6}$/, '') ||
          sceneStyle.backdropBackground,
      }}
    >
      <ThemedHeartBackdrop sceneStyle={sceneStyle} isPaused={isMotionPaused} variant="fullscreen" />
      <div
        data-testid="webgl-fallback-heart"
        tabIndex={0}
        role="button"
        aria-label={heartAriaLabel}
        className="relative z-10 cursor-grab active:cursor-grabbing focus:outline-none focus:ring-4 focus:ring-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white rounded-full p-4 transition-transform duration-75 motion-reduce:transition-none select-none"
        style={{
          transform: `translate(${position.x}px, ${position.y}px)`,
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onKeyDown={handleKeyDown}
      >
        {assetPreset === 'extruded-heart' ? (
          <SculptedHeartSvg sceneStyle={sceneStyle} isPaused={isMotionPaused} width={240} height={228} />
        ) : (
          <AssetFallbackSvg
            assetPreset={assetPreset}
            primaryColor={primaryColor}
            secondaryColor={secondaryColor}
            width={240}
            height={220}
            className={isMotionPaused ? 'animate-none' : 'animate-pulse motion-reduce:animate-none'}
            style={{
              filter:
                glowFilter ||
                theme.glowFilter ||
                `drop-shadow(0 0 25px ${accentColor || 'rgba(244, 63, 94, 0.45)'}) drop-shadow(0 0 50px rgba(225, 29, 72, 0.25))`,
            }}
          />
        )}
        {(p1 || p2) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center pb-5 px-8 text-center pointer-events-none select-none text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.55)]">
            {p1 && (
              <span className="font-serif text-base sm:text-lg font-bold tracking-tight leading-tight max-w-[150px] break-words">
                {p1}
              </span>
            )}
            {p1 && p2 && (
              <span className="text-xs font-normal opacity-85 leading-none my-0.5">&amp;</span>
            )}
            {p2 && (
              <span className="font-serif text-base sm:text-lg font-bold tracking-tight leading-tight max-w-[150px] break-words">
                {p2}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * @page HeartPage
 * @description An interactive, physics-based 3D heart page using `@react-three/fiber` and `@react-three/rapier`.
 *
 * This page features a large, draggable 3D heart in the center of the screen. Users can
 * fling the heart around, and it will bounce off the edges of the screen. Colliding too
 * hard will cause the heart to "break" into two pieces, which then reform. The scene
 * includes a starry background, post-processing effects, and a reset button.
 *
 * @returns {JSX.Element} The rendered HeartPage component.
 */
export default function HeartClient({
  partner1Name,
  partner2Name,
  brideName,
  groomName,
  isAdmin: isAdminProp,
  isPreview: isPreviewProp,
}: {
  partner1Name?: string;
  partner2Name?: string;
  brideName?: string;
  groomName?: string;
  isAdmin?: boolean;
  isPreview?: boolean;
}) {
  const effectiveConfig = useEffectiveDemoSiteConfig({
    partner1Name: partner1Name || brideName || '',
    partner2Name: partner2Name || groomName || '',
  });
  const p1 = effectiveConfig.partner1Name || '';
  const p2 = effectiveConfig.partner2Name || '';
  const toast = useOptionalToast();
  const isClientEmbeddedPreview = useSyncExternalStore(
    subscribeToEmbeddedPreview,
    getClientEmbeddedPreviewSnapshot,
    () => Boolean(isPreviewProp),
  );
  const isEmbeddedPreview = Boolean(isPreviewProp) || isClientEmbeddedPreview;
  const {
    themePrimary,
    themeSecondary,
    themeAccent,
    themePreset,
    lighting,
    metalness,
    roughness,
    glowFilter,
    scene3d: themeScene3d,
    setPreviewConfig,
  } = useTheme();
  const demo = useOptionalDemo();
  const hasExpandedDemoToolbar = Boolean(demo?.isDemoMode && !demo.isToolbarCollapsed);
  const hasCollapsedDemoToolbar = Boolean(demo?.isDemoMode && demo.isToolbarCollapsed);
  const hintBottomClass = hasExpandedDemoToolbar
    ? 'bottom-20'
    : hasCollapsedDemoToolbar
      ? 'bottom-16'
      : 'bottom-6';
  const controlsBottomClass = hasExpandedDemoToolbar
    ? 'bottom-32'
    : hasCollapsedDemoToolbar
      ? 'bottom-28'
      : 'bottom-16';
  const [interacted, setInteracted] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const prefersReducedMotion = useReducedMotion();
  const [motionAnnouncement, setMotionAnnouncement] = useState('');
  const [scale, setScale] = useState(0.6);
  const [resetKey, setResetKey] = useState(0);
  const [canvasInstanceKey, setCanvasInstanceKey] = useState(0);
  const [sceneReady, setSceneReady] = useState(false);
  const [isContextLost, setIsContextLost] = useState(false);
  const [hasSceneError, setHasSceneError] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [sceneOverrides, setSceneOverrides] = useState<Partial<ThemeScene3D>>({});
  const [detectedAdmin, setDetectedAdmin] = useState(false);
  const [isSavingScene, setIsSavingScene] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{
    type: 'idle' | 'info' | 'success' | 'error';
    message: string;
  }>({ type: 'idle', message: '' });
  const customizeButtonRef = useRef<HTMLButtonElement | null>(null);
  const backHomeLinkRef = useRef<HTMLAnchorElement | null>(null);
  const bypassDirtyGuardRef = useRef(false);
  const isConfirmingExitRef = useRef(false);
  const heartSceneControlRef = useRef<HeartSceneHandle | null>(null);
  const [isBroken, setIsBroken] = useState(false);
  const [fallbackPosition, setFallbackPosition] = useState({ x: 0, y: 0 });
  const [controlAnnouncement, setControlAnnouncement] = useState('');
  const prevEasterEggRef = useRef(false);
  const webglSupported = useSyncExternalStore(
    subscribeToWebGLSupport,
    isWebGLAvailable,
    getServerWebGLSnapshot,
  );
  const [performanceTier, setPerformanceTier] = useState<PerformanceTier>(() =>
    resolveInitialPerformanceTier(),
  );

  const isAdmin = isEmbeddedPreview
    ? false
    : (isAdminProp ?? (Boolean(demo?.isDemoMode) || detectedAdmin));
  const isCustomizerOpen = !isEmbeddedPreview && isDrawerOpen;

  const themePresetDefaults = useMemo<ThemeScene3D>(
    () => resolveScene3DConfig(getPresetTokens(themePreset), DEFAULT_SCENE_3D),
    [themePreset],
  );

  const activeScene3d = useMemo<ThemeScene3D>(
    () =>
      isEmbeddedPreview
        ? themeScene3d
        : {
          asset: sceneOverrides.asset ?? themeScene3d.asset,
          animation: sceneOverrides.animation ?? themeScene3d.animation,
          lighting: sceneOverrides.lighting ?? themeScene3d.lighting,
          backdrop: sceneOverrides.backdrop ?? themeScene3d.backdrop,
        },
    [isEmbeddedPreview, sceneOverrides, themeScene3d],
  );
  const hasUnsavedChanges = useMemo(
    () =>
      !isEmbeddedPreview &&
      (activeScene3d.asset !== themeScene3d.asset ||
        activeScene3d.animation !== themeScene3d.animation ||
        activeScene3d.lighting !== themeScene3d.lighting ||
        activeScene3d.backdrop !== themeScene3d.backdrop),
    [isEmbeddedPreview, activeScene3d, themeScene3d],
  );
  const hasUnsavedAdminChanges = !isEmbeddedPreview && isAdmin && hasUnsavedChanges;
  const activeBackdrop =
    BACKDROP_REGISTRY[activeScene3d.backdrop] ?? BACKDROP_REGISTRY['starlight-noir'];
  const activeAsset = getAssetMetadata(activeScene3d.asset);
  const activeAssetTitle = formatAssetTitle(activeAsset);
  const activeAnimationMeta =
    SCENE_3D_ANIMATION_METADATA[activeScene3d.animation] ??
    SCENE_3D_ANIMATION_METADATA['classic-spin'];
  const isStaticPreset =
    !activeAnimationMeta.supportsIdleSpin && !activeAnimationMeta.supportsPulseSpeed;
  const effectivePaused = prefersReducedMotion || isStaticPreset || isPaused;
  const canToggleMotion = !prefersReducedMotion && !isStaticPreset;

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!mediaQuery?.addEventListener) {
      return;
    }

    const handleChange = (event: MediaQueryListEvent) => {
      setMotionAnnouncement(
        event.matches
          ? 'Reduced motion enabled. Animation paused.'
          : isStaticPreset
            ? 'Reduced motion disabled. Animation stays paused for Still Monument.'
            : isPaused
              ? 'Reduced motion disabled. Animation remains paused.'
              : 'Reduced motion disabled. Animation resumed.',
      );
    };

    mediaQuery.addEventListener('change', handleChange);

    return () => {
      mediaQuery.removeEventListener?.('change', handleChange);
    };
  }, [isStaticPreset, isPaused]);

  useEffect(() => {
    if (
      isEmbeddedPreview ||
      getClientEmbeddedPreviewSnapshot() ||
      isAdminProp !== undefined ||
      demo?.isDemoMode ||
      typeof fetch !== 'function'
    ) {
      return;
    }
    const controller = new AbortController();
    fetch(withBasePath('/api/admin/me'), { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data === 'object' && data.isAdmin === true) {
          setDetectedAdmin(true);
        }
      })
      .catch(() => {
        // Ignore network/abort errors when probing optional admin session
      });
    return () => controller.abort();
  }, [isEmbeddedPreview, isAdminProp, demo?.isDemoMode]);

  useEffect(() => {
    if (!hasUnsavedAdminChanges) {
      return;
    }
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (bypassDirtyGuardRef.current) {
        return;
      }
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedAdminChanges]);

  const handleBackHomeClick = useCallback(
    async (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (
        bypassDirtyGuardRef.current ||
        !hasUnsavedAdminChanges ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey ||
        e.button !== 0
      ) {
        return;
      }

      if (typeof toast?.confirm !== 'function') {
        return;
      }

      e.preventDefault();
      if (isConfirmingExitRef.current) {
        return;
      }
      isConfirmingExitRef.current = true;
      try {
        const confirmed = await toast.confirm(
          'Discard unsaved scene changes? Your 3D preset edits are not saved for guests yet.',
        );
        if (!confirmed) {
          return;
        }
        bypassDirtyGuardRef.current = true;
        setSceneOverrides({});
        try {
          if (backHomeLinkRef.current) {
            backHomeLinkRef.current.click();
          } else {
            window.location.assign(withBasePath('/'));
          }
        } finally {
          bypassDirtyGuardRef.current = false;
        }
      } finally {
        isConfirmingExitRef.current = false;
      }
    },
    [hasUnsavedAdminChanges, toast],
  );
  const markSceneReady = useCallback(() => {
    setSceneReady(true);
  }, []);
  const handleInteract = useCallback(() => {
    setInteracted(true);
  }, []);
  const handleTogglePause = useCallback(() => {
    if (!canToggleMotion) {
      return;
    }
    const nextPaused = !isPaused;
    setIsPaused(nextPaused);
    setMotionAnnouncement(nextPaused ? 'Animation paused.' : 'Animation resumed.');
  }, [canToggleMotion, isPaused]);
  const handleContextLost = useCallback(() => {
    setIsContextLost(true);
  }, []);
  const handleContextRestored = useCallback(() => {
    setIsContextLost(false);
    setInteracted(false);
    setIsBroken(false);
    setFallbackPosition({ x: 0, y: 0 });
    setControlAnnouncement('');
    prevEasterEggRef.current = false;
    setResetKey((prevKey) => prevKey + 1);
  }, []);
  const handleSceneError = useCallback(() => {
    setHasSceneError(true);
  }, []);
  const handleCloseDrawer = useCallback(() => {
    setIsDrawerOpen(false);
    requestAnimationFrame(() => {
      customizeButtonRef.current?.focus();
    });
  }, []);
  const handleSelectAsset = useCallback((asset: Scene3DAssetId) => {
    setSceneOverrides((prev) => ({ ...prev, asset }));
    setSaveStatus({ type: 'idle', message: '' });
  }, []);
  const handleSelectAnimation = useCallback(
    (animation: Scene3DAnimationId) => {
      setSceneOverrides((prev) => ({ ...prev, animation }));
      setSaveStatus({ type: 'idle', message: '' });

      if (prefersReducedMotion) {
        return;
      }

      const nextAnimationMeta =
        SCENE_3D_ANIMATION_METADATA[animation] ?? SCENE_3D_ANIMATION_METADATA['classic-spin'];
      const nextIsStaticPreset =
        !nextAnimationMeta.supportsIdleSpin && !nextAnimationMeta.supportsPulseSpeed;

      if (nextIsStaticPreset) {
        setMotionAnnouncement(`${nextAnimationMeta.label} selected. Animation stays paused.`);
      } else if (isStaticPreset) {
        setMotionAnnouncement(
          isPaused
            ? `${nextAnimationMeta.label} selected. Animation remains paused.`
            : `${nextAnimationMeta.label} selected. Animation resumed.`,
        );
      }
    },
    [prefersReducedMotion, isStaticPreset, isPaused],
  );
  const handleSelectLighting = useCallback((lightingId: Scene3DLightingId) => {
    setSceneOverrides((prev) => ({ ...prev, lighting: lightingId }));
    setSaveStatus({ type: 'idle', message: '' });
  }, []);
  const handleSelectBackdrop = useCallback((backdrop: Scene3DBackdropId) => {
    setSceneOverrides((prev) => ({ ...prev, backdrop }));
    setSaveStatus({ type: 'idle', message: '' });
  }, []);
  const handleResetSceneDefaults = useCallback(() => {
    setSceneOverrides(themePresetDefaults);
    setSaveStatus({
      type: 'info',
      message: isAdmin
        ? 'Previewing theme defaults. Click Save for Guests to apply.'
        : 'Previewing theme defaults.',
    });

    if (prefersReducedMotion) {
      return;
    }

    const defaultAnimationMeta =
      SCENE_3D_ANIMATION_METADATA[themePresetDefaults.animation] ??
      SCENE_3D_ANIMATION_METADATA['classic-spin'];
    const defaultIsStaticPreset =
      !defaultAnimationMeta.supportsIdleSpin && !defaultAnimationMeta.supportsPulseSpeed;

    if (defaultIsStaticPreset !== isStaticPreset) {
      setMotionAnnouncement(
        defaultIsStaticPreset
          ? `${defaultAnimationMeta.label} selected. Animation stays paused.`
          : isPaused
            ? `${defaultAnimationMeta.label} selected. Animation remains paused.`
            : `${defaultAnimationMeta.label} selected. Animation resumed.`,
      );
    }
  }, [themePresetDefaults, isAdmin, prefersReducedMotion, isStaticPreset, isPaused]);

  const handleSaveForGuests = useCallback(async () => {
    if (!isAdmin || isSavingScene || typeof fetch !== 'function') return;
    setIsSavingScene(true);
    setSaveStatus({ type: 'idle', message: '' });
    try {
      const settingsUrl = withBasePath('/api/admin/settings');
      const getRes = await fetch(settingsUrl);
      if (!getRes.ok) {
        throw new Error('Could not load current site settings.');
      }
      const getJson = await getRes.json();
      const currentSettings =
        getJson && typeof getJson === 'object' && 'data' in getJson && getJson.data
          ? getJson.data
          : getJson;
      const existingTokens =
        currentSettings?.themeTokens && typeof currentSettings.themeTokens === 'object'
          ? (currentSettings.themeTokens as Record<string, string>)
          : {};
      const existingScene3dConfig = mergeScene3dConfigs(
        normalizeScene3dConfig(currentSettings?.scene3dConfig),
        extractScene3dConfigFromTokens(existingTokens),
      );
      const nextThemeTokens = stripAll3DThemeTokens(existingTokens);
      const effectiveThemePreset =
        typeof currentSettings?.themePreset === 'string' && currentSettings.themePreset.trim()
          ? currentSettings.themePreset
          : themePreset;
      const nextScene3dConfig = stripPresetDefaultScenePresetsFromConfig(
        {
          ...existingScene3dConfig,
          schemaVersion: 1,
          asset: activeScene3d.asset,
          animation: activeScene3d.animation,
          lightingPreset: activeScene3d.lighting,
          backdrop: activeScene3d.backdrop,
        },
        effectiveThemePreset,
      );
      const putRes = await fetch(settingsUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...currentSettings,
          themeTokens: nextThemeTokens,
          scene3dConfig: nextScene3dConfig,
        }),
      });
      if (!putRes.ok) {
        throw new Error('Failed to save 3D scene presets.');
      }
      setPreviewConfig?.({
        themeTokens: nextThemeTokens,
        scene3dConfig: nextScene3dConfig,
      });
      setSceneOverrides({});
      setSaveStatus({ type: 'success', message: 'Scene presets saved for guests.' });
    } catch (error) {
      setSaveStatus({
        type: 'error',
        message: error instanceof Error ? error.message : 'Unable to save scene presets.',
      });
    } finally {
      setIsSavingScene(false);
    }
  }, [
    isAdmin,
    isSavingScene,
    activeScene3d,
    themePreset,
    setPreviewConfig,
  ]);

  const handleReset = () => {
    const recoveringFromFailure = isContextLost || hasSceneError;
    setInteracted(false);
    setIsBroken(false);
    setFallbackPosition({ x: 0, y: 0 });
    setControlAnnouncement('');
    prevEasterEggRef.current = false;
    setPerformanceTier(resolveInitialPerformanceTier());
    setResetKey((prevKey) => prevKey + 1);
    if (recoveringFromFailure) {
      setIsContextLost(false);
      setHasSceneError(false);
      setCanvasInstanceKey((prevKey) => prevKey + 1);
    }
  };

  const isRuntimeFallback = isContextLost || hasSceneError;
  const isFallbackActive = webglSupported === false || isRuntimeFallback;
  const showBreakAction = Boolean(webglSupported && !isRuntimeFallback && activeAsset.breakable);
  const runtimeFallbackNotice = isRuntimeFallback
    ? `Switched to 2D ${activeAsset.noun} after 3D graphics reset.`
    : '';
  const effectiveControlAnnouncement = controlAnnouncement || runtimeFallbackNotice;

  const handleBrokenChange = useCallback((broken: boolean) => {
    setIsBroken(broken);
  }, []);

  const handleEasterEggChange = useCallback((revealed: boolean) => {
    if (revealed && !prevEasterEggRef.current) {
      setControlAnnouncement('');
    }
    prevEasterEggRef.current = revealed;
  }, []);

  const handleMoveStep = useCallback(
    (dx: number, dy: number, directionLabel: string) => {
      if (isFallbackActive) {
        setFallbackPosition((prev) => ({
          x: prev.x + dx * HEART_MOVE_STEP_PX,
          y: prev.y - dy * HEART_MOVE_STEP_PX,
        }));
        setControlAnnouncement(directionLabel);
        return;
      }
      if (isBroken) return;
      heartSceneControlRef.current?.move(dx, dy);
      setControlAnnouncement(directionLabel);
    },
    [isFallbackActive, isBroken],
  );

  const handleToggleBreak = useCallback(() => {
    if (isFallbackActive || !activeAsset.breakable) return;
    setControlAnnouncement('');
    heartSceneControlRef.current?.toggleBreak();
  }, [isFallbackActive, activeAsset.breakable]);

  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth < 768;
      setScale(mobile ? 0.4 : 0.6);
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const pageHeading =
    p1 && p2
      ? `Interactive 3D ${activeAssetTitle} — ${p1} & ${p2}`
      : `Interactive 3D ${activeAssetTitle}`;
  const motionButtonLabel = prefersReducedMotion
    ? 'Reduced Motion Active'
    : isStaticPreset
      ? 'Still Preset Active'
      : effectivePaused
        ? 'Resume Animation'
        : 'Pause Animation';
  const motionButtonSrContext = prefersReducedMotion
    ? 'Motion is paused because reduced motion is active in your browser settings.'
    : isStaticPreset
      ? 'Motion is paused while the Still Monument preset is selected.'
      : undefined;

  return (
    <div
      className="fixed inset-0 select-none transition-colors duration-300"
      style={{ background: activeBackdrop.backgroundStyle }}
      data-backdrop-preset={activeScene3d.backdrop}
      data-testid={isFallbackActive ? 'webgl-fallback-container' : undefined}
    >
      <h1 className="sr-only">{pageHeading}</h1>
      <LiveStatusRegion
        data-testid="heart-animation-status"
        role={motionAnnouncement ? 'status' : undefined}
      >
        {motionAnnouncement}
      </LiveStatusRegion>
      <LiveStatusRegion
        data-testid="heart-control-status"
        role={effectiveControlAnnouncement || isFallbackActive ? 'status' : undefined}
      >
        {effectiveControlAnnouncement}
      </LiveStatusRegion>
      <div
        className={`absolute top-0 z-[60] m-4 flex flex-wrap items-center justify-end gap-2 transition-all duration-300 ${
          isCustomizerOpen ? 'right-0 sm:right-[376px]' : 'right-0'
        }`}
      >
        {isEmbeddedPreview && (
          <span
            data-testid="heart-live-preview-badge"
            className="pointer-events-none inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-stone-900/90 px-3 py-1.5 text-xs font-medium tracking-wide text-stone-100 shadow-lg backdrop-blur-md"
          >
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-400" />
            <span>Live Preview</span>
          </span>
        )}
        <Button
          type="button"
          variant="inverse"
          size="sm"
          pressed={effectivePaused}
          aria-disabled={!canToggleMotion}
          srContext={motionButtonSrContext}
          onClick={handleTogglePause}
        >
          {motionButtonLabel}
        </Button>
        <Button
          type="button"
          variant="inverse"
          size="sm"
          onClick={handleReset}
          aria-label={`Reset ${activeAsset.noun}`}
        >
          Reset
        </Button>
        {!isEmbeddedPreview && (
          <Link
            ref={backHomeLinkRef}
            href="/"
            onClick={handleBackHomeClick}
            className={getButtonClassName({ variant: 'inverse', size: 'sm' })}
            style={BUTTON_DEFAULT_STYLE}
          >
            Back Home
          </Link>
        )}
        {!isEmbeddedPreview && !isCustomizerOpen && (
          <Button
            ref={customizeButtonRef}
            type="button"
            variant="inverse"
            size="sm"
            aria-expanded={isCustomizerOpen}
            aria-controls="scene-customizer-drawer"
            onClick={() => setIsDrawerOpen(true)}
          >
            Customize Scene
          </Button>
        )}
      </div>
      {!isFallbackActive && !sceneReady && (
        <div
          data-testid="heart-loading-overlay"
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-sm text-white"
        >
          Loading…
        </div>
      )}
      {isFallbackActive && (
        <WebGLFallback
          key={`fallback-${resetKey}`}
          partner1Name={p1}
          partner2Name={p2}
          primaryColor={themePrimary}
          secondaryColor={themeSecondary}
          accentColor={themeAccent}
          assetPreset={activeScene3d.asset}
          animationPreset={activeScene3d.animation}
          backdropPreset={activeScene3d.backdrop}
          themePreset={themePreset}
          lighting={lighting}
          metalness={metalness}
          roughness={roughness}
          glowFilter={glowFilter}
          isPaused={effectivePaused}
          position={fallbackPosition}
          onPositionChange={setFallbackPosition}
          onMoveStep={handleMoveStep}
        />
      )}
      {webglSupported && !hasSceneError && (
        <ErrorBoundary
          key={`canvas-${canvasInstanceKey}`}
          onError={handleSceneError}
          fallback={null}
        >
          <HeartScene
            isContextLost={isContextLost}
            onContextLost={handleContextLost}
            onContextRestored={handleContextRestored}
            scale={scale}
            interacted={interacted}
            onInteract={handleInteract}
            isPaused={effectivePaused}
            performanceTier={performanceTier}
            onTierChange={setPerformanceTier}
            resetKey={resetKey}
            onReady={markSceneReady}
            primaryColor={themePrimary}
            secondaryColor={themeSecondary}
            accentColor={themeAccent}
            lighting={lighting}
            scene3d={activeScene3d}
            partner1Name={p1}
            partner2Name={p2}
            controlRef={heartSceneControlRef}
            onBrokenChange={handleBrokenChange}
            onEasterEggChange={handleEasterEggChange}
          />
        </ErrorBoundary>
      )}
      <SceneControlPad
        assetNoun={activeAsset.noun}
        assetTitle={activeAssetTitle}
        onMove={handleMoveStep}
        showBreakAction={showBreakAction}
        isBroken={isBroken}
        onToggleBreak={handleToggleBreak}
        controlsBottomClass={controlsBottomClass}
        controlsRightClass={isCustomizerOpen ? 'right-4 sm:right-[376px]' : 'right-4'}
      />
      {isCustomizerOpen && (
        <SceneCustomizerDrawer
          isOpen={isCustomizerOpen}
          onClose={handleCloseDrawer}
          triggerRef={customizeButtonRef}
          activeScene={activeScene3d}
          primaryColor={themePrimary}
          secondaryColor={themeSecondary}
          onSelectAsset={handleSelectAsset}
          onSelectAnimation={handleSelectAnimation}
          onSelectLighting={handleSelectLighting}
          onSelectBackdrop={handleSelectBackdrop}
          onResetDefaults={handleResetSceneDefaults}
          isAdmin={isAdmin}
          hasUnsavedChanges={hasUnsavedAdminChanges}
          prefersReducedMotion={prefersReducedMotion}
          isSaving={isSavingScene}
          saveStatus={saveStatus}
          onSaveForGuests={handleSaveForGuests}
          bottomPaddingClass={
            hasExpandedDemoToolbar ? 'pb-32' : hasCollapsedDemoToolbar ? 'pb-16' : 'pb-6'
          }
        />
      )}
      <div
        data-testid="heart-keyboard-hint"
        className={`pointer-events-none absolute ${hintBottomClass} left-1/2 z-20 w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-full border border-white/15 bg-stone-900/90 px-4 py-1.5 text-center text-xs tracking-wide text-stone-100 shadow-lg backdrop-blur-md`}
      >
        {isRuntimeFallback
          ? `Switched to 2D ${activeAsset.noun} after 3D graphics reset · Use arrow keys, buttons, or drag to move, or press Reset to retry 3D`
          : webglSupported === false
            ? `Use arrow keys, buttons, or drag to move the ${activeAsset.noun}`
            : activeAsset.breakable
              ? `Use arrow keys, buttons, or drag to move the ${activeAsset.noun}; Space, Enter, or center button to break ${activeAsset.isPlural ? 'them' : 'it'}`
              : `Use arrow keys, buttons, or drag to move the ${activeAsset.noun}`}
      </div>
    </div>
  );
}
