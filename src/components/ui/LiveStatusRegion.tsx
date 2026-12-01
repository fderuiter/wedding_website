import * as React from 'react';
import { cn } from '@/utils/cn';

export interface LiveStatusRegionProps extends React.HTMLAttributes<HTMLDivElement> {
  /**
   * When true (default), hides the live status region visually using `sr-only`
   * while keeping polite announcements exposed to assistive technologies.
   */
  visuallyHidden?: boolean;
}

/**
 * Shared polite ARIA live region (`role="status"` and `aria-live="polite"`)
 * for non-disruptive status updates per WCAG 2.2 SC 4.1.3 (Status Messages).
 */
export const LiveStatusRegion = React.forwardRef<HTMLDivElement, LiveStatusRegionProps>(
  ({ className, visuallyHidden = true, children, ...props }, ref) => (
    <div
      ref={ref}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={cn(visuallyHidden && 'sr-only', className)}
      {...props}
    >
      {children}
    </div>
  )
);

LiveStatusRegion.displayName = 'LiveStatusRegion';
