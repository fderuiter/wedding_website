'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import dynamic from 'next/dynamic';
import { Icon } from '@/components/ui/Icon';
import { sanitizeUrl } from '@/utils/urlSafety';
import { cn } from '@/utils/cn';
import type { GuestHelpDialogProps } from './GuestHelpDialog';

export type GuestHelpCategory = 'passcode' | 'dietary' | 'registry' | 'faq';

export interface GuestHelpFaqItem {
  id?: string;
  question: string;
  answer: string;
  category?: string | null;
  isVisible?: boolean | string | null;
  displayOrder?: number | null;
}

export interface GuestHelpConfig {
  contactEmail?: string | null;
  twilioFromNumber?: string | null;
  contactPhone?: string | null;
  partner1Name?: string | null;
  partner2Name?: string | null;
  brideName?: string | null;
  groomName?: string | null;
  rsvpOpen?: boolean | null;
  isRsvpOpen?: boolean | null;
  isMessagingActive?: boolean | null;
  rsvpDeadlineDate?: string | null;
  rsvpClosedMessage?: string | null;
  timezone?: string | null;
  faqs?: GuestHelpFaqItem[] | null;
}

const GuestHelpDialog = dynamic<GuestHelpDialogProps>(
  () => import('./GuestHelpDialog').then((mod) => mod.GuestHelpDialog),
  {
    ssr: false,
    loading: () => null,
  }
);

let hasPrefetchedGuestHelpDialog = false;
let guestHelpDialogPrefetchPromise: Promise<unknown> | null = null;

function preloadGuestHelpDialog(): Promise<unknown> | null {
  if (hasPrefetchedGuestHelpDialog && guestHelpDialogPrefetchPromise) {
    return guestHelpDialogPrefetchPromise;
  }
  hasPrefetchedGuestHelpDialog = true;
  guestHelpDialogPrefetchPromise = import('./GuestHelpDialog').catch(() => {
    hasPrefetchedGuestHelpDialog = false;
    guestHelpDialogPrefetchPromise = null;
  });
  return guestHelpDialogPrefetchPromise;
}

const SAFE_EMAIL_RE = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const SAFE_PHONE_RE = /^\+?[0-9()\-\s.]{7,25}$/;
const UNSAFE_RAW_RE = /[<>[\]\u0000-\u001F\u007F]/;
const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring,var(--color-primary,#B91C1C))]';

export function sanitizeConfigText(value?: string | null, maxLength = 120): string {
  if (!value || typeof value !== 'string') return '';

  let sanitized = value.replace(/[\u0000-\u001F\u007F]/g, '');

  let previous: string;
  do {
    previous = sanitized;
    sanitized = sanitized.replace(/<\/?[a-zA-Z!?][^<>]*>/g, '');
  } while (sanitized !== previous);

  do {
    previous = sanitized;
    sanitized = sanitized.replace(/\b(?:javascript|data|vbscript)\s*:/gi, '');
  } while (sanitized !== previous);

  return sanitized
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLength);
}

function captureActiveElement(fallback?: HTMLElement | null): HTMLElement | null {
  if (
    typeof document !== 'undefined' &&
    document.activeElement instanceof HTMLElement &&
    document.activeElement !== document.body &&
    document.activeElement !== document.documentElement
  ) {
    return document.activeElement;
  }
  return fallback ?? null;
}

export function getSafeHostEmailLink(
  rawEmail?: string | null
): { email: string; href: string } | null {
  if (!rawEmail || typeof rawEmail !== 'string' || UNSAFE_RAW_RE.test(rawEmail)) return null;
  const email = sanitizeConfigText(rawEmail, 254);
  if (!email || !SAFE_EMAIL_RE.test(email)) return null;
  const href = sanitizeUrl(`mailto:${email}?subject=Wedding%20Guest%20Question`);
  return href?.toLowerCase().startsWith('mailto:') ? { email, href } : null;
}

export function getSafeHostPhoneLink(
  rawPhone?: string | null
): { displayPhone: string; href: string } | null {
  if (!rawPhone || typeof rawPhone !== 'string' || UNSAFE_RAW_RE.test(rawPhone)) return null;
  const displayPhone = sanitizeConfigText(rawPhone, 30);
  if (!displayPhone || !SAFE_PHONE_RE.test(displayPhone)) return null;
  const digits = displayPhone.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  const href = sanitizeUrl(`tel:${displayPhone.startsWith('+') ? '+' : ''}${digits}`);
  return href?.toLowerCase().startsWith('tel:') ? { displayPhone, href } : null;
}

export function resolveHelpCategoryForPath(pathname?: string | null): GuestHelpCategory {
  if (!pathname) return 'passcode';
  if (pathname.startsWith('/registry')) return 'registry';
  if (pathname.startsWith('/guest')) return 'passcode';
  return 'dietary';
}

interface GuestHelpContextValue {
  hasProvider: boolean;
  isOpen: boolean;
  activeCategory: GuestHelpCategory;
  openHelp: (_category?: GuestHelpCategory, _configOverride?: GuestHelpConfig | null) => void;
  closeHelp: () => void;
  syncLiveConfig: (_liveConfig: Partial<GuestHelpConfig> | null) => void;
}

const GuestHelpContext = createContext<GuestHelpContextValue>({
  hasProvider: false,
  isOpen: false,
  activeCategory: 'passcode',
  openHelp: () => {},
  closeHelp: () => {},
  syncLiveConfig: () => {},
});

export function useGuestHelp(): GuestHelpContextValue {
  return useContext(GuestHelpContext);
}

export interface GuestHelpProviderProps {
  children: React.ReactNode;
  config?: GuestHelpConfig | null;
  pathname?: string | null;
}

export function GuestHelpProvider({ children, config, pathname }: GuestHelpProviderProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState<GuestHelpCategory>(() =>
    resolveHelpCategoryForPath(pathname)
  );
  const [liveConfig, setLiveConfig] = useState<Partial<GuestHelpConfig> | null>(null);
  const [triggerConfig, setTriggerConfig] = useState<GuestHelpConfig | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const openHelp = useCallback(
    (category?: GuestHelpCategory, configOverride?: GuestHelpConfig | null) => {
      triggerRef.current = captureActiveElement();
      setActiveCategory(category ?? resolveHelpCategoryForPath(pathname));
      setTriggerConfig(configOverride ?? null);
      setIsOpen(true);
    },
    [pathname]
  );
  const closeHelp = useCallback(() => {
    setIsOpen(false);
    setTriggerConfig(null);
  }, []);
  const syncLiveConfig = useCallback((nextLiveConfig: Partial<GuestHelpConfig> | null) => {
    setLiveConfig(nextLiveConfig);
  }, []);

  const mergedConfig = useMemo<GuestHelpConfig | null>(() => {
    if (!config && !liveConfig && !triggerConfig) return null;
    const resolvedFaqs = triggerConfig?.faqs ?? liveConfig?.faqs ?? config?.faqs;
    return {
      ...(config ?? {}),
      ...(liveConfig ?? {}),
      ...(triggerConfig ?? {}),
      ...(resolvedFaqs !== undefined ? { faqs: resolvedFaqs } : {}),
    };
  }, [config, liveConfig, triggerConfig]);

  const value = useMemo<GuestHelpContextValue>(
    () => ({ hasProvider: true, isOpen, activeCategory, openHelp, closeHelp, syncLiveConfig }),
    [isOpen, activeCategory, openHelp, closeHelp, syncLiveConfig]
  );

  return (
    <GuestHelpContext.Provider value={value}>
      {children}
      {isOpen && (
        <GuestHelpDialog
          isOpen={isOpen}
          onClose={closeHelp}
          initialCategory={activeCategory}
          config={mergedConfig}
          triggerRef={triggerRef}
        />
      )}
    </GuestHelpContext.Provider>
  );
}

export interface GuestHelpTriggerProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> {
  defaultCategory?: GuestHelpCategory;
  label?: string;
  variant?: 'inline' | 'navbar' | 'mobileNav';
  config?: GuestHelpConfig | null;
  onTrigger?: () => void;
  ref?: React.Ref<HTMLButtonElement>;
}

const VARIANT_CLS = {
  inline:
    'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 min-h-[28px] text-xs sm:text-sm font-semibold text-[var(--color-primary-text,var(--color-primary,#B91C1C))] hover:bg-[var(--btn-ghost-hover-bg,rgba(0,0,0,0.05))] dark:text-red-300 dark:hover:bg-zinc-700/60 focus-visible:ring-offset-1',
  navbar:
    'inline-flex items-center justify-center gap-1.5 px-3 py-1.5 min-h-[32px] min-w-[32px] rounded-md text-sm font-medium text-[var(--color-primary-text)] hover:bg-[var(--btn-ghost-hover-bg,rgba(0,0,0,0.05))] focus-visible:ring-offset-2',
  mobileNav:
    'flex w-full items-center gap-2 text-left px-3 py-2 rounded-md text-base font-medium text-[var(--color-primary-text)] hover:bg-[var(--btn-ghost-hover-bg,rgba(0,0,0,0.05))] focus-visible:ring-offset-2',
};

export function GuestHelpTrigger({
  defaultCategory,
  label = 'Need Help?',
  variant = 'inline',
  config,
  onTrigger,
  className,
  ref,
  onPointerEnter,
  onMouseEnter,
  onFocus,
  ...buttonProps
}: GuestHelpTriggerProps) {
  const context = useGuestHelp();
  const [localOpen, setLocalOpen] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);

  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={context.hasProvider ? context.isOpen : localOpen}
        onPointerEnter={(event) => {
          void preloadGuestHelpDialog();
          onPointerEnter?.(event);
        }}
        onMouseEnter={(event) => {
          void preloadGuestHelpDialog();
          onMouseEnter?.(event);
        }}
        onFocus={(event) => {
          void preloadGuestHelpDialog();
          onFocus?.(event);
        }}
        onClick={(event) => {
          if (context.hasProvider) {
            context.openHelp(defaultCategory, config);
          } else {
            triggerRef.current = captureActiveElement(event.currentTarget);
            setLocalOpen(true);
          }
          onTrigger?.();
        }}
        className={cn('transition-colors', FOCUS_RING, VARIANT_CLS[variant], className)}
        {...buttonProps}
      >
        <Icon name="HelpCircle" className="h-4 w-4 shrink-0" />
        <span>{label}</span>
      </button>
      {!context.hasProvider && localOpen && (
        <GuestHelpDialog
          isOpen={localOpen}
          onClose={() => setLocalOpen(false)}
          initialCategory={defaultCategory ?? 'passcode'}
          config={config}
          triggerRef={triggerRef}
        />
      )}
    </>
  );
}
