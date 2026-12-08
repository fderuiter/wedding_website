import * as React from 'react';
import { cn } from '@/utils/cn';

export interface LiveStatusRegionProps extends React.HTMLAttributes<HTMLElement> {
  /**
   * When true (default), hides the live status region visually using `sr-only`
   * while keeping announcements exposed to assistive technologies.
   */
  visuallyHidden?: boolean;
  /**
   * Announcement urgency:
   * - `'polite'` (default): `role="status"` and `aria-live="polite"`
   * - `'assertive'`: `role="alert"` and `aria-live="assertive"`
   */
  politeness?: 'polite' | 'assertive';
  /**
   * HTML element to render (`'div'` by default, or `'span'` for inline and table-cell contexts).
   */
  as?: 'div' | 'span';
}

/**
 * Shared ARIA live region (`role="status"` / `aria-live="polite"` by default,
 * or `role="alert"` / `aria-live="assertive"` when `politeness="assertive"`)
 * for status updates per WCAG 2.2 SC 4.1.3 (Status Messages).
 */
export const LiveStatusRegion = React.forwardRef<
  HTMLDivElement | HTMLSpanElement,
  LiveStatusRegionProps
>(({ className, visuallyHidden = true, politeness = 'polite', as = 'div', children, ...props }, ref) => {
  const role = politeness === 'assertive' ? 'alert' : 'status';
  const sharedProps = {
    role,
    'aria-live': politeness,
    'aria-atomic': 'true' as const,
    className: cn(visuallyHidden && 'sr-only', className),
    ...props,
  };

  if (as === 'span') {
    return (
      <span ref={ref as React.Ref<HTMLSpanElement>} {...sharedProps}>
        {children}
      </span>
    );
  }

  return (
    <div ref={ref as React.Ref<HTMLDivElement>} {...sharedProps}>
      {children}
    </div>
  );
});

LiveStatusRegion.displayName = 'LiveStatusRegion';
