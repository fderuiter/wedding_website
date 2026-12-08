'use client';

import * as React from 'react';
import { useState, useCallback } from 'react';
import { useTheme } from '@/components/ThemeProvider';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { cn } from '@/utils/cn';

interface MotionToggleProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onToggle'> {
  onToggle?: (nextReduced: boolean, message: string) => void;
}

export const MotionToggle = React.forwardRef<HTMLButtonElement, MotionToggleProps>(
  ({ className, onToggle, onClick, ...props }, ref) => {
    const { isReducedMotion, setMotionPreference } = useTheme();
    const [localAnnouncement, setLocalAnnouncement] = useState('');

    const handleClick = useCallback(
      (event: React.MouseEvent<HTMLButtonElement>) => {
        const nextReduced = !isReducedMotion;
        setMotionPreference(nextReduced ? 'reduced' : 'full');

        const message = nextReduced
          ? 'Animations paused site-wide'
          : 'Animations resumed site-wide';

        if (onToggle) {
          onToggle(nextReduced, message);
        } else {
          setLocalAnnouncement((prev) => (prev === message ? `${message}\u00A0` : message));
        }

        onClick?.(event);
      },
      [isReducedMotion, onClick, onToggle, setMotionPreference]
    );

    const label = isReducedMotion ? 'Resume motion' : 'Pause motion';
    const title = isReducedMotion
      ? 'Resume animations site-wide'
      : 'Pause animations site-wide';

    return (
      <>
        <button
          ref={ref}
          type="button"
          aria-pressed={isReducedMotion}
          title={title}
          onClick={handleClick}
          data-testid="motion-toggle"
          className={cn(
            'inline-flex items-center justify-center gap-1.5 px-2.5 py-1 min-h-[32px] rounded-full text-xs font-medium whitespace-nowrap shrink-0 border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
            isReducedMotion
              ? 'border-[var(--color-primary-text)]/40 bg-[var(--color-primary)]/10 text-[var(--color-primary-text)] hover:bg-[var(--color-primary)]/15'
              : 'border-[var(--color-surface-border,rgba(0,0,0,0.2))] bg-[var(--color-background,#ffffff)] text-[var(--color-primary-text)] hover:bg-[var(--btn-ghost-hover-bg,rgba(0,0,0,0.05))]',
            className
          )}
          {...props}
        >
          <Icon
            name={isReducedMotion ? 'PlayCircle' : 'PauseCircle'}
            className="h-3.5 w-3.5 shrink-0"
            aria-hidden="true"
          />
          <span>{label}</span>
        </button>
        {!onToggle && (
          <LiveStatusRegion data-testid="motion-toggle-live-status">
            {localAnnouncement}
          </LiveStatusRegion>
        )}
      </>
    );
  }
);

MotionToggle.displayName = 'MotionToggle';
