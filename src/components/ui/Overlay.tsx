'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useOverlay } from '@/hooks/useOverlay';
import { useTheme } from '@/components/ThemeProvider';
import { getPresetTokens, parseDurationSec } from '@/lib/theme/presets';
import { cn } from '@/utils/cn';

type OverlayPhase = 'closed' | 'entering' | 'open' | 'exiting';

function shouldSkipOverlayAnimations(): boolean {
  if (typeof window === 'undefined') {
    return true;
  }
  const userAgent = window.navigator?.userAgent ?? '';
  if (
    /jsdom/i.test(userAgent) ||
    userAgent.includes('HeadlessChrome') ||
    window.navigator?.webdriver === true
  ) {
    return true;
  }
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return true;
  }
  return false;
}

export interface OverlayProps {
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  id?: string;
  animationType?: 'scale' | 'slide-down' | 'fade';
  layoutClassName?: string;
  role?: string;
  'aria-modal'?: boolean | 'true' | 'false';
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  modal?: boolean;
  allowToastInteraction?: boolean;
  triggerRef?: React.RefObject<HTMLElement | null>;
  ref?: React.Ref<HTMLDivElement>;
}

export function Overlay({
  isOpen,
  onClose,
  children,
  className,
  style,
  id,
  animationType = 'scale',
  layoutClassName = 'fixed inset-0 z-50 flex items-center justify-center p-4',
  role,
  'aria-modal': ariaModal,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledby,
  'aria-describedby': ariaDescribedby,
  modal,
  allowToastInteraction,
  triggerRef,
  ref,
}: OverlayProps) {
  const isModalOverlay = modal ?? Boolean(ariaModal === true || ariaModal === 'true');
  const shouldAllowToasts = allowToastInteraction ?? role !== 'alertdialog';
  const backdropRef = useRef<HTMLDivElement>(null);
  const { overlayRef, handleBackdropClick } = useOverlay(isOpen, onClose, {
    triggerRef,
    inertRootRef: isModalOverlay ? backdropRef : undefined,
    allowToastInteraction: shouldAllowToasts,
  });

  const { themePreset } = useTheme();
  const presetTokens = getPresetTokens(themePreset);
  const durationNormal = parseDurationSec(presetTokens['--motion-duration-normal'], 0.2);

  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  const [phase, setPhase] = useState<OverlayPhase>(() => {
    if (!isOpen) return 'closed';
    return shouldSkipOverlayAnimations() || durationNormal <= 0 ? 'open' : 'entering';
  });

  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    const skipAnimations = shouldSkipOverlayAnimations() || durationNormal <= 0;
    if (isOpen) {
      setPhase(phase === 'exiting' || skipAnimations ? 'open' : 'entering');
    } else if (skipAnimations || phase === 'closed' || phase === 'entering') {
      setPhase('closed');
    } else {
      setPhase('exiting');
    }
  }

  useEffect(() => {
    if (phase === 'entering') {
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setPhase('open');
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) {
          window.cancelAnimationFrame(raf2);
        }
      };
    }

    if (phase === 'exiting') {
      const fallbackMs = Math.ceil(durationNormal * 1000) + 50;
      const timer = window.setTimeout(() => {
        setPhase('closed');
      }, fallbackMs);
      return () => {
        window.clearTimeout(timer);
      };
    }

    return undefined;
  }, [phase, durationNormal]);

  const handleBackdropTransitionEnd = useCallback(
    (e: React.TransitionEvent<HTMLDivElement>) => {
      if (
        phase === 'exiting' &&
        e.target === e.currentTarget &&
        (!e.propertyName || e.propertyName === 'opacity')
      ) {
        setPhase('closed');
      }
    },
    [phase]
  );

  const setOverlayRef = useCallback(
    (node: HTMLDivElement | null) => {
      overlayRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [overlayRef, ref]
  );

  if (phase === 'closed') {
    return null;
  }

  const backdropStyle = {
    backgroundColor: 'var(--dialog-backdrop, rgba(0, 0, 0, 0.6))',
    '--overlay-duration': `${durationNormal}s`,
  } as React.CSSProperties;

  const overlayContent = (
    <div
      ref={backdropRef}
      id={id}
      data-state={phase}
      className={cn(layoutClassName, 'bg-black/60 backdrop-blur-sm overlay-backdrop')}
      style={backdropStyle}
      onClick={handleBackdropClick}
      onTransitionEnd={handleBackdropTransitionEnd}
      aria-hidden={!isOpen ? true : undefined}
      role={role}
      aria-modal={ariaModal}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledby}
      aria-describedby={ariaDescribedby}
    >
      <div
        ref={setOverlayRef}
        data-state={phase}
        data-animation={animationType}
        className={cn('overlay-panel', className)}
        style={style}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );

  if (isModalOverlay && typeof document !== 'undefined') {
    return createPortal(overlayContent, document.body);
  }

  return overlayContent;
}
