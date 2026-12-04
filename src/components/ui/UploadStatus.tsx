import React from 'react';
import { cn } from '@/utils/cn';
import { Icon } from './Icon';

export interface UploadAlertProps extends React.ComponentPropsWithRef<'p'> {
  showIcon?: boolean;
  announce?: boolean;
  recoveryHint?: string;
}

export function UploadAlert({
  className,
  showIcon = false,
  announce = true,
  recoveryHint,
  children,
  ref,
  ...props
}: UploadAlertProps) {
  return (
    <p
      ref={ref}
      {...(announce ? { role: 'alert' } : {})}
      className={cn(
        'text-xs font-medium text-[var(--color-error-text,#dc2626)] flex items-start gap-1.5',
        className
      )}
      {...props}
    >
      {showIcon && (
        <Icon name="AlertTriangle" className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
      )}
      <span className="min-w-0">
        <span>{children}</span>
        {recoveryHint && (
          <span
            data-testid="upload-error-recovery-hint"
            className="block font-normal text-[var(--color-muted-text,#4b5563)] dark:text-stone-300 mt-0.5"
          >
            {recoveryHint}
          </span>
        )}
      </span>
    </p>
  );
}

export interface UploadStatusNoticeProps extends React.ComponentPropsWithRef<'div'> {
  showIcon?: boolean;
  announce?: boolean;
}

export function UploadStatusNotice({
  className,
  showIcon = true,
  announce = true,
  children,
  ref,
  ...props
}: UploadStatusNoticeProps) {
  return (
    <div
      ref={ref}
      {...(announce ? { role: 'status', 'aria-live': 'polite' as const } : {})}
      className={cn(
        'text-xs font-medium bg-[var(--color-warning-bg,rgba(245,158,11,0.1))] text-[var(--color-warning-text,#78350f)] p-2 rounded-lg border border-[var(--color-warning-border,rgba(245,158,11,0.3))] flex items-center gap-1.5',
        className
      )}
      {...props}
    >
      {showIcon && <Icon name="Info" className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
      <span>{children}</span>
    </div>
  );
}

export interface UploadProgressBarProps extends React.ComponentPropsWithRef<'div'> {
  value: number;
  filename: string;
}

export function UploadProgressBar({
  value,
  filename,
  className,
  'aria-label': ariaLabel,
  ref,
  ...props
}: UploadProgressBarProps) {
  const clampedValue = Math.max(0, Math.min(100, Math.round(value)));

  return (
    <div
      ref={ref}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clampedValue}
      aria-label={ariaLabel ?? `Uploading ${filename}`}
      className={cn(
        'w-full bg-stone-200 dark:bg-stone-800 rounded-full h-2 overflow-hidden forced-colors:border forced-colors:border-[ButtonText]',
        className
      )}
      {...props}
    >
      <div
        className="bg-[var(--color-primary,#B91C1C)] h-full rounded-full transition-all duration-300 forced-colors:bg-[Highlight]"
        style={{ width: `${clampedValue}%` }}
      />
    </div>
  );
}
