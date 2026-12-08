import React from 'react';
import { cn } from '@/utils/cn';
import { Icon } from './Icon';

export interface ButtonProps extends React.ComponentPropsWithRef<'button'> {
  variant?: 'primary' | 'secondary' | 'success' | 'danger' | 'ghost' | 'outline' | 'inverse';
  size?: 'sm' | 'md' | 'lg';
  pressed?: boolean;
  srContext?: string;
  busy?: boolean;
}

export const BUTTON_DEFAULT_STYLE: React.CSSProperties = {
  borderRadius: 'var(--btn-radius, 0.375rem)',
  fontWeight: 'var(--btn-font-weight, 500)',
};

const BUTTON_BASE_STYLES =
  'inline-flex items-center justify-center text-center text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:forced-colors:outline focus-visible:forced-colors:outline-2 disabled:opacity-50 disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:cursor-not-allowed aria-busy:cursor-wait';

const BUTTON_VARIANTS: Record<NonNullable<ButtonProps['variant']>, string> = {
  primary:
    'bg-[var(--btn-primary-bg,var(--color-primary,#B91C1C))] text-[var(--btn-primary-text,#ffffff)] hover:bg-[var(--btn-primary-hover-bg,var(--color-primary,#B91C1C))] border border-[var(--btn-primary-border,transparent)] focus-visible:ring-[var(--btn-focus-ring,var(--color-focus-ring,var(--color-primary,#B91C1C)))] forced-colors:border forced-colors:border-[ButtonText]',
  secondary:
    'bg-[var(--btn-secondary-bg,var(--color-secondary,#B45309))] text-[var(--btn-secondary-text,#ffffff)] hover:bg-[var(--btn-secondary-hover-bg,var(--color-secondary,#B45309))] border border-[var(--btn-secondary-border,transparent)] focus-visible:ring-[var(--btn-focus-ring,var(--color-focus-ring,var(--color-secondary,#B45309)))] forced-colors:border forced-colors:border-[ButtonText]',
  success:
    'bg-[var(--btn-success-bg,#15803d)] text-[var(--btn-success-text,#ffffff)] hover:bg-[var(--btn-success-hover-bg,#166534)] border border-[var(--btn-success-border,transparent)] focus-visible:ring-[var(--btn-focus-ring,var(--color-focus-ring,#15803d))] forced-colors:border forced-colors:border-[ButtonText]',
  danger:
    'bg-[var(--btn-danger-bg,#b91c1c)] text-[var(--btn-danger-text,#ffffff)] hover:bg-[var(--btn-danger-hover-bg,#991b1b)] border border-transparent focus-visible:ring-[var(--btn-focus-ring,var(--color-error-text,#b91c1c))] forced-colors:border forced-colors:border-[ButtonText]',
  ghost:
    'bg-[var(--btn-ghost-bg,transparent)] text-[var(--btn-ghost-text,var(--color-primary-text,inherit))] hover:bg-[var(--btn-ghost-hover-bg,rgba(0,0,0,0.05))] focus-visible:ring-[var(--btn-focus-ring,var(--color-focus-ring,var(--color-primary,#B91C1C)))]',
  outline:
    'bg-[var(--btn-outline-bg,transparent)] text-[var(--btn-outline-text,var(--color-primary-text,inherit))] border border-[var(--btn-outline-border,var(--color-surface-border,#6b7280))] hover:bg-[var(--btn-outline-hover-bg,rgba(0,0,0,0.05))] focus-visible:ring-[var(--btn-focus-ring,var(--color-focus-ring,var(--color-primary,#B91C1C)))]',
  inverse:
    'bg-[var(--toast-action-bg,#ffffff)] text-[var(--toast-action-text,#111827)] hover:bg-[var(--toast-action-hover-bg,#e5e7eb)] border border-transparent focus-visible:ring-[var(--toast-action-bg,#ffffff)] focus-visible:ring-offset-[var(--toast-action-text,#111827)] forced-colors:border forced-colors:border-[ButtonText]',
};

const BUTTON_SIZES: Record<NonNullable<ButtonProps['size']>, string> = {
  sm: 'min-h-8 py-1.5 px-3 text-xs',
  md: 'min-h-10 py-2 px-4',
  lg: 'min-h-12 py-2.5 px-8 text-lg',
};

const EXPLICIT_POSITION_CLASS_RE = /(?:^|\s)!?(?:static|fixed|absolute|relative|sticky)(?:\s|$)/;

export function getButtonClassName({
  variant = 'primary',
  size = 'md',
  isPressed = false,
  className,
}: {
  variant?: NonNullable<ButtonProps['variant']>;
  size?: NonNullable<ButtonProps['size']>;
  isPressed?: boolean;
  className?: string;
} = {}): string {
  const positionStyle = className && EXPLICIT_POSITION_CLASS_RE.test(className) ? '' : 'relative';
  const pressedStyles = isPressed
    ? 'ring-2 ring-offset-1 ring-current forced-colors:outline forced-colors:outline-2'
    : '';
  return cn(
    positionStyle,
    BUTTON_BASE_STYLES,
    BUTTON_VARIANTS[variant],
    BUTTON_SIZES[size],
    pressedStyles,
    className
  );
}

export function Button({
  className,
  variant = 'primary',
  size = 'md',
  pressed,
  srContext,
  busy,
  style,
  disabled,
  type,
  onClick,
  onKeyDown,
  children,
  'aria-busy': ariaBusyProp,
  'aria-disabled': ariaDisabledProp,
  'aria-pressed': ariaPressedProp,
  ref,
  ...props
}: ButtonProps) {
  const isAriaDisabled = ariaDisabledProp === true || ariaDisabledProp === 'true';
  const isBusy = Boolean(busy);
  const isDisabled = Boolean(disabled) || isAriaDisabled || isBusy;
  const resolvedAriaBusy = busy !== undefined ? (busy ? true : undefined) : ariaBusyProp;
  const resolvedAriaPressed = pressed !== undefined ? pressed : ariaPressedProp;
  const isPressed =
    pressed === true ||
    (pressed === undefined && (ariaPressedProp === true || ariaPressedProp === 'true'));

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (isDisabled) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    onClick?.(e);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (isDisabled && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    onKeyDown?.(e);
  };

  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled}
      aria-busy={resolvedAriaBusy}
      aria-disabled={isDisabled ? true : undefined}
      aria-pressed={resolvedAriaPressed}
      style={{
        ...BUTTON_DEFAULT_STYLE,
        ...style,
      }}
      className={getButtonClassName({ variant, size, isPressed, className })}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      {...props}
    >
      {isPressed && (
        <Icon
          name="Check"
          className="mr-1.5 h-3.5 w-3.5 shrink-0"
          aria-hidden="true"
        />
      )}
      {children}
      {srContext ? <span className="sr-only">{` ${srContext}`}</span> : null}
    </button>
  );
}
