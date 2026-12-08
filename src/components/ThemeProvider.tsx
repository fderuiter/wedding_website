'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  type ThemePreset,
  THEME_PRESETS,
  getPresetTokens,
  DEFAULT_THEME_PRESET,
} from '@/lib/theme/presets';
import {
  DEFAULT_SCENE_3D,
  resolveScene3DConfig,
  type ThemeScene3D,
} from '@/lib/theme/scene3d';
import { PHYSICS_CONSTANTS } from '@/app/heart/constants';
import { isFeatureEnabled } from '@/lib/modules';
import {
  DEFAULT_SCENE3D_CONFIG,
  SCENE3D_BOUNDS,
  clampScene3dNumber,
  normalizeScene3dConfig,
  type NumericRange,
  type Scene3dConfig,
} from '@/lib/scene3d';
import {
  sanitizeColor,
  sanitizePreset,
  sanitizeLayoutToken,
  sanitizeFontToken,
  sanitizeTokenValue,
  generateThemeStylesheet,
} from '@/lib/theme/stylesheet';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type MotionPreference = 'system' | 'reduced' | 'full';
type ResolvedMotion = 'reduced' | 'full';
export type RsvpAccessMode = 'CODE_ONLY' | 'PASSCODE_AND_NAME' | 'OPEN_NAME_LOOKUP';

export type ThemePhysics = {
  accessibilityImpulse: number;
  dragVelocityMultiplier: number;
  bumpImpulseY: number;
  bumpImpulseRandomMultiplier: number;
  breakForceThreshold: number;
  explosionImpulseLeft: { x: number; y: number; z: number };
  explosionImpulseRight: { x: number; y: number; z: number };
  explosionTorqueStrength: number;
  returnForceMultiplier: number;
  pulseSpeedDragging: number;
  pulseSpeedIdle: number;
  pulseScaleMultiplier: number;
  idleRotationSpeed: number;
};

export type ThemeExtrusion = {
  depth: number;
  bevelEnabled: boolean;
  bevelThickness: number;
  bevelSize: number;
  bevelSegments: number;
};

export type ThemeLighting = {
  ambientIntensity: number;
  directionalIntensity: number;
};

export type { ThemeScene3D };

type ThemeContextType = {
  timezone: string;
  contactEmail: string;
  contactPhone: string;
  isMessagingActive: boolean;
  rsvpAccessMode: RsvpAccessMode;
  showAddToCalendar: boolean;
  themePrimary: string;
  themeSecondary: string;
  themeAccent: string;
  themeOutline: string;
  themePreset: ThemePreset;
  fontHeading: string;
  fontBody: string;
  fontMono: string;
  themeMode: ThemeMode;
  mode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  resolvedTheme: ResolvedTheme;
  motionPreference: MotionPreference;
  setMotionPreference: (pref: MotionPreference) => void;
  resolvedMotion: ResolvedMotion;
  isReducedMotion: boolean;
  layoutContainerMaxWidth: string;
  layoutGridGap: string;
  layoutCardPadding: string;
  layoutBorderRadius: string;
  metalness: number;
  roughness: number;
  envMapIntensity: number;
  cardPerspective: number;
  cardMaxRotation: number;
  cardSpringStiffness: number;
  cardSpringDamping: number;
  physics: ThemePhysics;
  extrusion: ThemeExtrusion;
  lighting: ThemeLighting;
  scene3dConfig: Scene3dConfig;
  scene3d: ThemeScene3D;
  glowFilter: string;
  hasThemeProvider?: boolean;
  setPreviewConfig?: (_preview: Partial<NonNullable<ThemeProviderProps['config']>> | null) => void;
};

const ThemeContext = createContext<ThemeContextType>({
  timezone: '',
  contactEmail: '',
  contactPhone: '',
  isMessagingActive: false,
  rsvpAccessMode: 'PASSCODE_AND_NAME',
  showAddToCalendar: true,
  themePrimary: '#B91C1C',
  themeSecondary: '#B45309',
  themeAccent: '#D4AF37',
  themeOutline: '#000000',
  themePreset: DEFAULT_THEME_PRESET,
  fontHeading: THEME_PRESETS[DEFAULT_THEME_PRESET]['--font-heading'],
  fontBody: THEME_PRESETS[DEFAULT_THEME_PRESET]['--font-body'],
  fontMono: THEME_PRESETS[DEFAULT_THEME_PRESET]['--font-mono'],
  themeMode: 'system',
  mode: 'system',
  setThemeMode: () => {},
  resolvedTheme: 'light',
  motionPreference: 'system',
  setMotionPreference: () => {},
  resolvedMotion: 'full',
  isReducedMotion: false,
  layoutContainerMaxWidth: '64rem',
  layoutGridGap: '1.5rem',
  layoutCardPadding: '2rem',
  layoutBorderRadius: '1rem',
  metalness: 1,
  roughness: 0.2,
  envMapIntensity: 1.2,
  cardPerspective: 1000,
  cardMaxRotation: 10,
  cardSpringStiffness: 300,
  cardSpringDamping: 20,
  physics: {
    accessibilityImpulse: PHYSICS_CONSTANTS.ACCESSIBILITY_IMPULSE,
    dragVelocityMultiplier: PHYSICS_CONSTANTS.DRAG_VELOCITY_MULTIPLIER,
    bumpImpulseY: PHYSICS_CONSTANTS.BUMP_IMPULSE_Y,
    bumpImpulseRandomMultiplier: PHYSICS_CONSTANTS.BUMP_IMPULSE_RANDOM_MULTIPLIER,
    breakForceThreshold: PHYSICS_CONSTANTS.BREAK_FORCE_THRESHOLD,
    explosionImpulseLeft: PHYSICS_CONSTANTS.EXPLOSION_IMPULSE_LEFT,
    explosionImpulseRight: PHYSICS_CONSTANTS.EXPLOSION_IMPULSE_RIGHT,
    explosionTorqueStrength: PHYSICS_CONSTANTS.EXPLOSION_TORQUE_STRENGTH,
    returnForceMultiplier: PHYSICS_CONSTANTS.RETURN_FORCE_MULTIPLIER,
    pulseSpeedDragging: PHYSICS_CONSTANTS.PULSE_SPEED_DRAGGING,
    pulseSpeedIdle: PHYSICS_CONSTANTS.PULSE_SPEED_IDLE,
    pulseScaleMultiplier: PHYSICS_CONSTANTS.PULSE_SCALE_MULTIPLIER,
    idleRotationSpeed: PHYSICS_CONSTANTS.IDLE_ROTATION_SPEED,
  },
  extrusion: {
    depth: 1.3,
    bevelEnabled: true,
    bevelThickness: 0.25,
    bevelSize: 0.18,
    bevelSegments: 4,
  },
  lighting: {
    ambientIntensity: 0.8,
    directionalIntensity: 1.6,
  },
  scene3dConfig: DEFAULT_SCENE3D_CONFIG,
  scene3d: DEFAULT_SCENE_3D,
  glowFilter: 'drop-shadow(0 0 10px var(--color-accent, #D4AF37))',
  hasThemeProvider: false,
  setPreviewConfig: () => {},
});

export const useTheme = () => useContext(ThemeContext);

const emptySubscribe = () => () => {};

function readDocumentThemeClass(): ResolvedTheme | null {
  if (typeof document === 'undefined' || !document.documentElement?.classList) {
    return null;
  }
  if (document.documentElement.classList.contains('dark')) {
    return 'dark';
  }
  if (document.documentElement.classList.contains('light')) {
    return 'light';
  }
  return null;
}

function readCookieThemeMode(): ThemeMode | null {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') {
    return null;
  }
  const match = document.cookie.match(/(?:^|;\s*)theme_mode=(dark|light|system)(?:;|$)/);
  return match ? (match[1] as ThemeMode) : null;
}

function readDocumentMotionAttr(): ResolvedMotion | null {
  if (typeof document === 'undefined' || !document.documentElement) {
    return null;
  }
  const attr = document.documentElement.getAttribute('data-motion');
  if (attr === 'reduced') return 'reduced';
  if (attr === 'full') return 'full';
  return null;
}

function readCookieMotionPreference(): MotionPreference | null {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') {
    return null;
  }
  const match = document.cookie.match(/(?:^|;\s*)motion_preference=(system|reduced|full)(?:;|$)/);
  return match ? (match[1] as MotionPreference) : null;
}

function getSystemMotion(): ResolvedMotion {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (mql && typeof mql.matches === 'boolean') {
      return mql.matches ? 'reduced' : 'full';
    }
  }
  const docMotion = readDocumentMotionAttr();
  if (docMotion) {
    return docMotion;
  }
  return 'full';
}

function applyResolvedMotion(resolved: ResolvedMotion, pref: MotionPreference) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (resolved === 'reduced') {
    if (root.getAttribute('data-motion') !== 'reduced') {
      root.setAttribute('data-motion', 'reduced');
    }
  } else if (pref === 'full') {
    if (root.getAttribute('data-motion') !== 'full') {
      root.setAttribute('data-motion', 'full');
    }
  } else {
    if (root.hasAttribute('data-motion')) {
      root.removeAttribute('data-motion');
    }
  }
}

function getSystemTheme(): ResolvedTheme {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    if (mql && typeof mql.matches === 'boolean') {
      return mql.matches ? 'dark' : 'light';
    }
  }
  const docTheme = readDocumentThemeClass();
  if (docTheme) {
    return docTheme;
  }
  return 'light';
}

function applyResolvedTheme(resolved: ResolvedTheme) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (resolved === 'dark') {
    if (!root.classList.contains('dark')) {
      root.classList.add('dark');
    }
    if (root.classList.contains('light')) {
      root.classList.remove('light');
    }
  } else {
    if (!root.classList.contains('light')) {
      root.classList.add('light');
    }
    if (root.classList.contains('dark')) {
      root.classList.remove('dark');
    }
  }
}

type ThemeProviderProps = {
  children: React.ReactNode;
  config?: {
    timezone?: string | null;
    contactEmail?: string | null;
    contactPhone?: string | null;
    twilioFromNumber?: string | null;
    isMessagingActive?: boolean | null;
    rsvpAccessMode?: RsvpAccessMode | string | null;
    showAddToCalendar?: boolean | null;
    modules?: unknown;
    colorPrimary?: string | null;
    colorSecondary?: string | null;
    themePreset?: ThemePreset | string | null;
    themeTokens?: Record<string, string>;
    scene3dConfig?: Scene3dConfig | null;
    typographyScale?: Record<string, string> | null;
    spacingScale?: Record<string, string> | null;
    borderTreatment?: Record<string, string> | null;
    brandDimensions?: Record<string, string> | null;
    brandLogoWidth?: string | null;
    brandLogoHeight?: string | null;
    brandHeroHeight?: string | null;
    brandWatermarkWidth?: string | null;
    brandWatermarkOpacity?: string | null;
    brandBadgeSize?: string | null;
    layoutContainerMaxWidth?: string | null;
    layoutGridGap?: string | null;
    layoutCardPadding?: string | null;
    layoutBorderRadius?: string | null;
    fontHeading?: string | null;
    fontBody?: string | null;
    fontMono?: string | null;
  };
  initialThemeMode?: ThemeMode;
  initialMotionPreference?: MotionPreference;
  hasServerStylesheet?: boolean;
};

function resolveCalendarFeatureFlag(propConfig?: {
  showAddToCalendar?: boolean | null;
  modules?: unknown;
}): boolean {
  return (
    propConfig?.showAddToCalendar !== false &&
    isFeatureEnabled('addToCalendar', propConfig?.modules)
  );
}

function mergeCalendarPreviewConfig(
  current: NormalizedThemeConfig,
  patch: Partial<NonNullable<ThemeProviderProps['config']>>
): ThemeProviderProps['config'] {
  const merged: ThemeProviderProps['config'] = {
    ...current,
    ...patch,
  };
  const hasShowPatch = 'showAddToCalendar' in patch && typeof patch.showAddToCalendar === 'boolean';
  const hasModulePatch =
    'modules' in patch &&
    Boolean(patch.modules && typeof patch.modules === 'object' && !Array.isArray(patch.modules)) &&
    'addToCalendar' in (patch.modules as Record<string, unknown>);

  if (hasShowPatch && !hasModulePatch && current.modules && typeof current.modules === 'object') {
    merged.modules = {
      ...(current.modules as Record<string, unknown>),
      addToCalendar: patch.showAddToCalendar,
    };
  } else if (hasModulePatch && !hasShowPatch) {
    const nextModuleFlag = (patch.modules as Record<string, unknown>).addToCalendar;
    if (typeof nextModuleFlag === 'boolean') {
      merged.showAddToCalendar = nextModuleFlag;
    }
  }
  return merged;
}

function normalizeThemeConfig(propConfig?: ThemeProviderProps['config']) {
  return {
    timezone: typeof propConfig?.timezone === 'string' ? propConfig.timezone.trim() : '',
    contactEmail: propConfig?.contactEmail || '',
    contactPhone: propConfig?.contactPhone || propConfig?.twilioFromNumber || '',
    isMessagingActive: Boolean(propConfig?.isMessagingActive),
    rsvpAccessMode:
      propConfig?.rsvpAccessMode === 'CODE_ONLY' ||
      propConfig?.rsvpAccessMode === 'OPEN_NAME_LOOKUP'
        ? (propConfig.rsvpAccessMode as RsvpAccessMode)
        : ('PASSCODE_AND_NAME' as RsvpAccessMode),
    showAddToCalendar:
      typeof propConfig?.showAddToCalendar === 'boolean' ? propConfig.showAddToCalendar : true,
    modules: propConfig?.modules,
    resolvedShowAddToCalendar: resolveCalendarFeatureFlag(propConfig),
    colorPrimary: sanitizeColor(propConfig?.colorPrimary, '#B91C1C'),
    colorSecondary: sanitizeColor(propConfig?.colorSecondary, '#B45309'),
    themePreset: sanitizePreset(propConfig?.themePreset, DEFAULT_THEME_PRESET),
    themeTokens: propConfig?.themeTokens || {},
    scene3dConfig: propConfig?.scene3dConfig ?? undefined,
    typographyScale: propConfig?.typographyScale || {},
    spacingScale: propConfig?.spacingScale || {},
    borderTreatment: propConfig?.borderTreatment || {},
    brandDimensions: propConfig?.brandDimensions || {},
    brandLogoWidth: propConfig?.brandLogoWidth || null,
    brandLogoHeight: propConfig?.brandLogoHeight || null,
    brandHeroHeight: propConfig?.brandHeroHeight || null,
    brandWatermarkWidth: propConfig?.brandWatermarkWidth || null,
    brandWatermarkOpacity: propConfig?.brandWatermarkOpacity || null,
    brandBadgeSize: propConfig?.brandBadgeSize || null,
    layoutContainerMaxWidth: sanitizeLayoutToken(propConfig?.layoutContainerMaxWidth, '64rem'),
    layoutGridGap: sanitizeLayoutToken(propConfig?.layoutGridGap, '1.5rem'),
    layoutCardPadding: sanitizeLayoutToken(propConfig?.layoutCardPadding, '2rem'),
    layoutBorderRadius: sanitizeLayoutToken(propConfig?.layoutBorderRadius, '1rem'),
    fontHeading: propConfig?.fontHeading,
    fontBody: propConfig?.fontBody,
    fontMono: propConfig?.fontMono,
  };
}

type NormalizedThemeConfig = ReturnType<typeof normalizeThemeConfig>;

function parseTokenNum(
  val: string | undefined,
  fallback: number,
  range: NumericRange,
  options?: { integer?: boolean },
): number {
  if (!val) return clampScene3dNumber(fallback, range, fallback, options);
  const parsed = parseFloat(val);
  return clampScene3dNumber(parsed, range, fallback, options);
}

function resolveScene3dNum(
  configVal: number | undefined,
  tokenVal: string | undefined,
  fallback: number,
  range: NumericRange,
  options?: { integer?: boolean },
): number {
  if (configVal !== undefined) {
    return clampScene3dNumber(configVal, range, fallback, options);
  }
  return parseTokenNum(tokenVal, fallback, range, options);
}

function parseTokenBool(val: string | undefined, fallback: boolean): boolean {
  if (!val) return fallback;
  const clean = val.trim().toLowerCase();
  if (clean === 'true') return true;
  if (clean === 'false') return false;
  return fallback;
}

export function ThemeProvider({ 
  children,
  config: propConfig,
  initialThemeMode = 'system',
  initialMotionPreference = 'system',
  hasServerStylesheet = false,
}: ThemeProviderProps) {
  const baseConfig = useMemo(() => normalizeThemeConfig(propConfig), [propConfig]);
  const [draftConfigOverride, setDraftConfigOverride] = useState<{
    base: NormalizedThemeConfig;
    value: NormalizedThemeConfig;
  } | null>(null);

  const setPreviewConfig = useCallback(
    (preview: Partial<NonNullable<ThemeProviderProps['config']>> | null) => {
      if (preview === null) {
        setDraftConfigOverride(null);
        return;
      }
      setDraftConfigOverride((prev) => {
        const current = prev && prev.base === baseConfig ? prev.value : baseConfig;
        return {
          base: baseConfig,
          value: normalizeThemeConfig(mergeCalendarPreviewConfig(current, preview)),
        };
      });
    },
    [baseConfig]
  );

  const config =
    draftConfigOverride && draftConfigOverride.base === baseConfig
      ? draftConfigOverride.value
      : baseConfig;

  const stylesString = useMemo(() => {
    return generateThemeStylesheet(config);
  }, [config]);

  const isHydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  const [userThemeMode, setUserThemeMode] = useState<ThemeMode | null>(null);
  const [systemThemeOverride, setSystemThemeOverride] = useState<ResolvedTheme | null>(null);
  const [userMotionPreference, setUserMotionPreference] = useState<MotionPreference | null>(null);
  const [systemMotionOverride, setSystemMotionOverride] = useState<ResolvedMotion | null>(null);

  const themeMode = useMemo<ThemeMode>(() => {
    if (userThemeMode !== null) {
      return userThemeMode;
    }
    if (typeof window === 'undefined') {
      return initialThemeMode;
    }
    if (!initialThemeMode || initialThemeMode === 'system') {
      try {
        const saved = localStorage.getItem('theme_mode');
        if (saved === 'light' || saved === 'dark' || saved === 'system') {
          return saved;
        }
      } catch {}
      const cookieMode = readCookieThemeMode();
      if (cookieMode) {
        return cookieMode;
      }
    }
    return initialThemeMode;
  }, [userThemeMode, initialThemeMode]);

  const resolvedTheme = useMemo<ResolvedTheme>(() => {
    if (themeMode === 'light') return 'light';
    if (themeMode === 'dark') return 'dark';
    if (typeof document === 'undefined') {
      return 'light';
    }
    if (systemThemeOverride !== null) {
      return systemThemeOverride;
    }
    const docTheme = readDocumentThemeClass();
    if (docTheme) {
      return docTheme;
    }
    if (!isHydrated) {
      return getSystemTheme();
    }
    return getSystemTheme();
  }, [themeMode, isHydrated, systemThemeOverride]);

  useEffect(() => {
    applyResolvedTheme(resolvedTheme);
  }, [resolvedTheme]);

  const motionPreference = useMemo<MotionPreference>(() => {
    if (userMotionPreference !== null) {
      return userMotionPreference;
    }
    if (typeof window === 'undefined') {
      return initialMotionPreference;
    }
    if (!initialMotionPreference || initialMotionPreference === 'system') {
      try {
        const saved = localStorage.getItem('motion_preference');
        if (saved === 'system' || saved === 'reduced' || saved === 'full') {
          return saved;
        }
      } catch {}
      const cookiePref = readCookieMotionPreference();
      if (cookiePref) {
        return cookiePref;
      }
    }
    return initialMotionPreference;
  }, [userMotionPreference, initialMotionPreference]);

  const resolvedMotion = useMemo<ResolvedMotion>(() => {
    if (motionPreference === 'reduced') return 'reduced';
    if (motionPreference === 'full') return 'full';
    if (typeof document === 'undefined') {
      return 'full';
    }
    if (systemMotionOverride !== null) {
      return systemMotionOverride;
    }
    if (!isHydrated) {
      const docMotion = readDocumentMotionAttr();
      if (docMotion) {
        return docMotion;
      }
    }
    return getSystemMotion();
  }, [motionPreference, isHydrated, systemMotionOverride]);

  const isReducedMotion = resolvedMotion === 'reduced';

  useEffect(() => {
    applyResolvedMotion(resolvedMotion, motionPreference);
  }, [resolvedMotion, motionPreference]);

  useEffect(() => {
    if (motionPreference !== 'system') return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!mediaQuery?.addEventListener) return;

    const handleChange = (e: MediaQueryListEvent) => {
      const newResolved: ResolvedMotion = e.matches ? 'reduced' : 'full';
      setSystemMotionOverride(newResolved);
      applyResolvedMotion(newResolved, 'system');
    };

    mediaQuery.addEventListener('change', handleChange);

    return () => {
      mediaQuery.removeEventListener?.('change', handleChange);
    };
  }, [motionPreference]);

  const setMotionPreference = useCallback((newPref: MotionPreference) => {
    setUserMotionPreference(newPref);
    setSystemMotionOverride(newPref === 'system' ? getSystemMotion() : null);

    try {
      localStorage.setItem('motion_preference', newPref);
    } catch {}

    try {
      document.cookie = `motion_preference=${newPref}; path=/; max-age=31536000; SameSite=Lax`;
    } catch {}

    const resolved: ResolvedMotion =
      newPref === 'reduced'
        ? 'reduced'
        : newPref === 'full'
          ? 'full'
          : getSystemMotion();

    applyResolvedMotion(resolved, newPref);
  }, []);

  // Reconcile and synchronize existing stylesheet on client hydration and dynamic updates
  useEffect(() => {
    if (hasServerStylesheet) {
      const el = document.getElementById('dynamic-theme-style');
      if (el && el.textContent !== stylesString) {
        el.textContent = stylesString;
      }
    }
    const serverStyle = document.getElementById('server-theme-styles');
    if (serverStyle) {
      serverStyle.remove();
    }
  }, [hasServerStylesheet, stylesString]);

  // System preference change listener when mode is 'system'
  useEffect(() => {
    if (themeMode !== 'system') return;
    if (typeof window === 'undefined' || !window.matchMedia) return;

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    if (!mediaQuery?.addEventListener) return;

    const handleChange = (e: MediaQueryListEvent) => {
      const newResolved: ResolvedTheme = e.matches ? 'dark' : 'light';
      setSystemThemeOverride(newResolved);
      applyResolvedTheme(newResolved);
    };

    mediaQuery.addEventListener('change', handleChange);

    return () => {
      mediaQuery.removeEventListener?.('change', handleChange);
    };
  }, [themeMode]);

  const setThemeMode = (newMode: ThemeMode) => {
    setUserThemeMode(newMode);
    setSystemThemeOverride(newMode === 'system' ? getSystemTheme() : null);

    try {
      localStorage.setItem('theme_mode', newMode);
    } catch {}

    try {
      document.cookie = `theme_mode=${newMode}; path=/; max-age=31536000; SameSite=Lax`;
    } catch {}

    let resolved: ResolvedTheme = 'dark';
    if (newMode === 'light') {
      resolved = 'light';
    } else if (newMode === 'dark') {
      resolved = 'dark';
    } else {
      resolved = getSystemTheme();
    }

    applyResolvedTheme(resolved);
  };

  useEffect(() => {
    // Only listen for messages if inside an iframe
    if (typeof window !== 'undefined' && window !== window.parent) {
      const handleMessage = (event: MessageEvent) => {
        if (event.data?.type === 'DRAFT_UPDATE' && event.data.draftType === 'config') {
          const draftData = event.data.draftData || {};
          setDraftConfigOverride((prev) => {
            const current = prev && prev.base === baseConfig ? prev.value : baseConfig;
            return {
              base: baseConfig,
              value: normalizeThemeConfig(mergeCalendarPreviewConfig(current, draftData)),
            };
          });
        }
      };
      window.addEventListener('message', handleMessage);
      return () => window.removeEventListener('message', handleMessage);
    }
  }, [baseConfig]);

  const theme = useMemo(() => {
    let primary = '#B91C1C';
    let secondary = '#B45309';
    let accent = '#D4AF37';
    let outline = '#000000';
    let containerMaxWidth = '64rem';
    let gridGap = '1.5rem';
    let cardPadding = '2rem';
    let borderRadius = '1rem';

    try {
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const rootElement = typeof document !== 'undefined' ? document.documentElement : null;
        if (rootElement) {
          const styles = window.getComputedStyle(rootElement);
          if (styles && typeof styles.getPropertyValue === 'function') {
            primary = styles.getPropertyValue('--color-primary').trim() || '#B91C1C';
            secondary = styles.getPropertyValue('--color-secondary').trim() || '#B45309';
            accent = styles.getPropertyValue('--color-accent').trim() || '#D4AF37';
            outline = styles.getPropertyValue('--color-outline').trim() || '#000000';
            containerMaxWidth = styles.getPropertyValue('--container-max-w').trim() || '64rem';
            gridGap = styles.getPropertyValue('--grid-gap').trim() || '1.5rem';
            cardPadding = styles.getPropertyValue('--card-padding').trim() || '2rem';
            borderRadius = styles.getPropertyValue('--radius-card').trim() || '1rem';
          }
        }
      }
    } catch {
      // Gracefully recover from unreadable styling contexts or missing layout capabilities
    }

    return {
      themePrimary: sanitizeColor(config?.colorPrimary, sanitizeColor(primary, '#B91C1C')),
      themeSecondary: sanitizeColor(config?.colorSecondary, sanitizeColor(secondary, '#B45309')),
      themeAccent: sanitizeColor(accent, '#D4AF37'),
      themeOutline: sanitizeColor(outline, '#000000'),
      themePreset: config.themePreset,
      layoutContainerMaxWidth: sanitizeLayoutToken(config?.layoutContainerMaxWidth, sanitizeLayoutToken(containerMaxWidth, '64rem')),
      layoutGridGap: sanitizeLayoutToken(config?.layoutGridGap, sanitizeLayoutToken(gridGap, '1.5rem')),
      layoutCardPadding: sanitizeLayoutToken(config?.layoutCardPadding, sanitizeLayoutToken(cardPadding, '2rem')),
      layoutBorderRadius: sanitizeLayoutToken(config?.layoutBorderRadius, sanitizeLayoutToken(borderRadius, '1rem')),
    };
  }, [config]);

  const themePreset = config?.themePreset;
  const themeTokens = config?.themeTokens;

  const activePresetTokens = useMemo(() => {
    const base = getPresetTokens(themePreset);
    if (themeTokens && typeof themeTokens === 'object') {
      return { ...base, ...themeTokens };
    }
    return base;
  }, [themePreset, themeTokens]);

  const fontHeading = sanitizeFontToken(config?.fontHeading, activePresetTokens['--font-heading']);
  const fontBody = sanitizeFontToken(config?.fontBody, activePresetTokens['--font-body']);
  const fontMono = sanitizeFontToken(config?.fontMono, activePresetTokens['--font-mono']);

  const scene3dConfig = useMemo(
    () => normalizeScene3dConfig(config?.scene3dConfig),
    [config?.scene3dConfig],
  );

  const metalness = resolveScene3dNum(
    scene3dConfig.material?.metalness,
    activePresetTokens['--3d-metalness'],
    1,
    SCENE3D_BOUNDS.material.metalness,
  );
  const roughness = resolveScene3dNum(
    scene3dConfig.material?.roughness,
    activePresetTokens['--3d-roughness'],
    0.2,
    SCENE3D_BOUNDS.material.roughness,
  );
  const envMapIntensity = resolveScene3dNum(
    scene3dConfig.material?.envMapIntensity,
    activePresetTokens['--3d-env-map-intensity'],
    1.2,
    SCENE3D_BOUNDS.material.envMapIntensity,
  );
  const cardPerspective = parseTokenNum(
    activePresetTokens['--card-perspective'],
    1000,
    SCENE3D_BOUNDS.card.perspective,
  );
  const cardMaxRotation = parseTokenNum(
    activePresetTokens['--card-max-rotation'],
    10,
    SCENE3D_BOUNDS.card.maxRotation,
  );
  const cardSpringStiffness = parseTokenNum(
    activePresetTokens['--card-spring-stiffness'],
    300,
    SCENE3D_BOUNDS.card.springStiffness,
  );
  const cardSpringDamping = parseTokenNum(
    activePresetTokens['--card-spring-damping'],
    20,
    SCENE3D_BOUNDS.card.springDamping,
  );

  const physics = useMemo<ThemePhysics>(() => ({
    accessibilityImpulse: resolveScene3dNum(
      scene3dConfig.physics?.accessibilityImpulse,
      activePresetTokens['--3d-physics-accessibility-impulse'],
      PHYSICS_CONSTANTS.ACCESSIBILITY_IMPULSE,
      SCENE3D_BOUNDS.physics.accessibilityImpulse,
    ),
    dragVelocityMultiplier: resolveScene3dNum(
      scene3dConfig.physics?.dragVelocityMultiplier,
      activePresetTokens['--3d-physics-drag-velocity-multiplier'],
      PHYSICS_CONSTANTS.DRAG_VELOCITY_MULTIPLIER,
      SCENE3D_BOUNDS.physics.dragVelocityMultiplier,
    ),
    bumpImpulseY: resolveScene3dNum(
      scene3dConfig.physics?.bumpImpulseY,
      activePresetTokens['--3d-physics-bump-impulse-y'],
      PHYSICS_CONSTANTS.BUMP_IMPULSE_Y,
      SCENE3D_BOUNDS.physics.bumpImpulseY,
    ),
    bumpImpulseRandomMultiplier: resolveScene3dNum(
      scene3dConfig.physics?.bumpImpulseRandomMultiplier,
      activePresetTokens['--3d-physics-bump-impulse-random-multiplier'],
      PHYSICS_CONSTANTS.BUMP_IMPULSE_RANDOM_MULTIPLIER,
      SCENE3D_BOUNDS.physics.bumpImpulseRandomMultiplier,
    ),
    breakForceThreshold: resolveScene3dNum(
      scene3dConfig.physics?.breakForceThreshold,
      activePresetTokens['--3d-physics-break-force-threshold'],
      PHYSICS_CONSTANTS.BREAK_FORCE_THRESHOLD,
      SCENE3D_BOUNDS.physics.breakForceThreshold,
    ),
    explosionImpulseLeft: {
      x: resolveScene3dNum(
        scene3dConfig.physics?.explosionImpulseLeft?.x,
        activePresetTokens['--3d-physics-explosion-impulse-left-x'],
        PHYSICS_CONSTANTS.EXPLOSION_IMPULSE_LEFT.x,
        SCENE3D_BOUNDS.physics.explosionImpulseAxis,
      ),
      y: resolveScene3dNum(
        scene3dConfig.physics?.explosionImpulseLeft?.y,
        activePresetTokens['--3d-physics-explosion-impulse-left-y'],
        PHYSICS_CONSTANTS.EXPLOSION_IMPULSE_LEFT.y,
        SCENE3D_BOUNDS.physics.explosionImpulseAxis,
      ),
      z: resolveScene3dNum(
        scene3dConfig.physics?.explosionImpulseLeft?.z,
        activePresetTokens['--3d-physics-explosion-impulse-left-z'],
        PHYSICS_CONSTANTS.EXPLOSION_IMPULSE_LEFT.z,
        SCENE3D_BOUNDS.physics.explosionImpulseAxis,
      ),
    },
    explosionImpulseRight: {
      x: resolveScene3dNum(
        scene3dConfig.physics?.explosionImpulseRight?.x,
        activePresetTokens['--3d-physics-explosion-impulse-right-x'],
        PHYSICS_CONSTANTS.EXPLOSION_IMPULSE_RIGHT.x,
        SCENE3D_BOUNDS.physics.explosionImpulseAxis,
      ),
      y: resolveScene3dNum(
        scene3dConfig.physics?.explosionImpulseRight?.y,
        activePresetTokens['--3d-physics-explosion-impulse-right-y'],
        PHYSICS_CONSTANTS.EXPLOSION_IMPULSE_RIGHT.y,
        SCENE3D_BOUNDS.physics.explosionImpulseAxis,
      ),
      z: resolveScene3dNum(
        scene3dConfig.physics?.explosionImpulseRight?.z,
        activePresetTokens['--3d-physics-explosion-impulse-right-z'],
        PHYSICS_CONSTANTS.EXPLOSION_IMPULSE_RIGHT.z,
        SCENE3D_BOUNDS.physics.explosionImpulseAxis,
      ),
    },
    explosionTorqueStrength: resolveScene3dNum(
      scene3dConfig.physics?.explosionTorqueStrength,
      activePresetTokens['--3d-physics-explosion-torque-strength'],
      PHYSICS_CONSTANTS.EXPLOSION_TORQUE_STRENGTH,
      SCENE3D_BOUNDS.physics.explosionTorqueStrength,
    ),
    returnForceMultiplier: resolveScene3dNum(
      scene3dConfig.physics?.returnForceMultiplier,
      activePresetTokens['--3d-physics-return-force-multiplier'],
      PHYSICS_CONSTANTS.RETURN_FORCE_MULTIPLIER,
      SCENE3D_BOUNDS.physics.returnForceMultiplier,
    ),
    pulseSpeedDragging: resolveScene3dNum(
      scene3dConfig.physics?.pulseSpeedDragging,
      activePresetTokens['--3d-physics-pulse-speed-dragging'],
      PHYSICS_CONSTANTS.PULSE_SPEED_DRAGGING,
      SCENE3D_BOUNDS.physics.pulseSpeedDragging,
    ),
    pulseSpeedIdle: resolveScene3dNum(
      scene3dConfig.physics?.pulseSpeedIdle,
      activePresetTokens['--3d-physics-pulse-speed-idle'],
      PHYSICS_CONSTANTS.PULSE_SPEED_IDLE,
      SCENE3D_BOUNDS.physics.pulseSpeedIdle,
    ),
    pulseScaleMultiplier: resolveScene3dNum(
      scene3dConfig.physics?.pulseScaleMultiplier,
      activePresetTokens['--3d-physics-pulse-scale-multiplier'],
      PHYSICS_CONSTANTS.PULSE_SCALE_MULTIPLIER,
      SCENE3D_BOUNDS.physics.pulseScaleMultiplier,
    ),
    idleRotationSpeed: resolveScene3dNum(
      scene3dConfig.physics?.idleRotationSpeed,
      activePresetTokens['--3d-physics-idle-rotation-speed'],
      PHYSICS_CONSTANTS.IDLE_ROTATION_SPEED,
      SCENE3D_BOUNDS.physics.idleRotationSpeed,
    ),
  }), [activePresetTokens, scene3dConfig]);

  const extrusion = useMemo<ThemeExtrusion>(() => ({
    depth: resolveScene3dNum(
      scene3dConfig.extrusion?.depth,
      activePresetTokens['--3d-extrusion-depth'],
      1.3,
      SCENE3D_BOUNDS.extrusion.depth,
    ),
    bevelEnabled:
      scene3dConfig.extrusion?.bevelEnabled ??
      parseTokenBool(activePresetTokens['--3d-extrusion-bevel-enabled'], true),
    bevelThickness: resolveScene3dNum(
      scene3dConfig.extrusion?.bevelThickness,
      activePresetTokens['--3d-extrusion-bevel-thickness'],
      0.25,
      SCENE3D_BOUNDS.extrusion.bevelThickness,
    ),
    bevelSize: resolveScene3dNum(
      scene3dConfig.extrusion?.bevelSize,
      activePresetTokens['--3d-extrusion-bevel-size'],
      0.18,
      SCENE3D_BOUNDS.extrusion.bevelSize,
    ),
    bevelSegments: resolveScene3dNum(
      scene3dConfig.extrusion?.bevelSegments,
      activePresetTokens['--3d-extrusion-bevel-segments'],
      4,
      SCENE3D_BOUNDS.extrusion.bevelSegments,
      { integer: true },
    ),
  }), [activePresetTokens, scene3dConfig]);

  const lighting = useMemo<ThemeLighting>(() => ({
    ambientIntensity: resolveScene3dNum(
      scene3dConfig.lighting?.ambientIntensity,
      activePresetTokens['--3d-light-ambient-intensity'],
      0.8,
      SCENE3D_BOUNDS.lighting.ambientIntensity,
    ),
    directionalIntensity: resolveScene3dNum(
      scene3dConfig.lighting?.directionalIntensity,
      activePresetTokens['--3d-light-directional-intensity'],
      1.6,
      SCENE3D_BOUNDS.lighting.directionalIntensity,
    ),
  }), [activePresetTokens, scene3dConfig]);

  const scene3d = useMemo<ThemeScene3D>(() => {
    const presetDefaults = resolveScene3DConfig(getPresetTokens(themePreset), DEFAULT_SCENE_3D);
    return resolveScene3DConfig(activePresetTokens, presetDefaults);
  }, [activePresetTokens, themePreset]);

  const glowFilter = useMemo<string>(() => {
    return sanitizeTokenValue(activePresetTokens['--glow-filter']) || 'drop-shadow(0 0 10px var(--color-accent, #D4AF37))';
  }, [activePresetTokens]);

  const contextValue: ThemeContextType = {
    timezone: config.timezone || '',
    contactEmail: config.contactEmail || '',
    contactPhone: config.contactPhone || '',
    isMessagingActive: Boolean(config.isMessagingActive),
    rsvpAccessMode: config.rsvpAccessMode,
    showAddToCalendar: config.resolvedShowAddToCalendar,
    ...theme,
    fontHeading,
    fontBody,
    fontMono,
    metalness,
    roughness,
    envMapIntensity,
    cardPerspective,
    cardMaxRotation,
    cardSpringStiffness,
    cardSpringDamping,
    physics,
    extrusion,
    lighting,
    scene3dConfig,
    scene3d,
    glowFilter,
    themeMode,
    mode: themeMode,
    setThemeMode,
    resolvedTheme,
    motionPreference,
    setMotionPreference,
    resolvedMotion,
    isReducedMotion,
    hasThemeProvider: true,
    setPreviewConfig,
  };

  return (
    <ThemeContext.Provider value={contextValue}>
      {!hasServerStylesheet && <style id="dynamic-theme-style">{stylesString}</style>}
      {children}
    </ThemeContext.Provider>
  );
}
