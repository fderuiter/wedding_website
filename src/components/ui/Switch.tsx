'use client';

import React from 'react';
import { cn } from '@/utils/cn';

type SwitchSize = 'sm' | 'md';
type SwitchTone = 'primary' | 'success';

export interface SwitchProps
  extends Omit<React.ComponentPropsWithRef<'button'>, 'role' | 'aria-checked' | 'onChange'> {
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
  size?: SwitchSize;
  tone?: SwitchTone;
}

const SWITCH_TRACK_SIZES: Record<SwitchSize, string> = {
  sm: 'h-4 w-7',
  md: 'h-6 w-11',
};

const SWITCH_THUMB_SIZES: Record<SwitchSize, { base: string; checked: string; unchecked: string }> = {
  sm: {
    base: 'h-3 w-3',
    checked: 'translate-x-3',
    unchecked: 'translate-x-0',
  },
  md: {
    base: 'h-5 w-5',
    checked: 'translate-x-5',
    unchecked: 'translate-x-0',
  },
};

const SWITCH_CHECKED_TONES: Record<SwitchTone, string> = {
  primary: 'bg-primary',
  success: 'bg-[var(--btn-success-bg,#15803d)]',
};

// Calibrated neutral OFF track (#78716c): 4.80:1 against #ffffff (light container & white thumb),
// 3.16:1 against #292524 (dark stone-800), and 3.08:1 against #1f2937 (dark gray-800).
const SWITCH_UNCHECKED_TRACK = 'bg-stone-500';

export function Switch({
  checked,
  onCheckedChange,
  size = 'md',
  tone = 'primary',
  disabled = false,
  className,
  onClick,
  ref,
  ...props
}: SwitchProps) {
  const thumb = SWITCH_THUMB_SIZES[size];

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (!event.defaultPrevented && !disabled) {
      onCheckedChange?.(!checked);
    }
  };

  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={handleClick}
      className={cn(
        'relative inline-flex shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--input-focus-ring,var(--color-focus-ring,var(--color-primary,#B91C1C)))] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 forced-colors:border-[ButtonText]',
        SWITCH_TRACK_SIZES[size],
        checked ? SWITCH_CHECKED_TONES[tone] : SWITCH_UNCHECKED_TRACK,
        className
      )}
      {...props}
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none inline-block transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out forced-colors:bg-[ButtonText]',
          thumb.base,
          checked ? thumb.checked : thumb.unchecked
        )}
      />
    </button>
  );
}
