'use client';

import React, { useId, useRef } from 'react';
import { cn } from '@/utils/cn';
import { Icon } from './Icon';

export interface SegmentedTabItem<T extends string = string> {
  value: T;
  label: React.ReactNode;
  count?: number | string;
  icon?: React.ReactNode;
  disabled?: boolean;
  'aria-label'?: string;
  'data-testid'?: string;
  id?: string;
  panelId?: string;
  content?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  onPointerEnter?: React.PointerEventHandler<HTMLButtonElement>;
  onMouseEnter?: React.MouseEventHandler<HTMLButtonElement>;
  onFocus?: React.FocusEventHandler<HTMLButtonElement>;
}

type TablistAccessibleLabel =
  | { 'aria-label': string; 'aria-labelledby'?: string }
  | { 'aria-labelledby': string; 'aria-label'?: string };

export type SegmentedTabsProps<T extends string = string> = Omit<
  React.ComponentPropsWithRef<'div'>,
  'onChange' | 'aria-label' | 'aria-labelledby' | 'role'
> &
  TablistAccessibleLabel & {
    tabs: SegmentedTabItem<T>[];
    value: T;
    onChange: (_value: T) => void;
    idPrefix?: string;
    panelId?: string;
    size?: 'sm' | 'md';
    variant?: 'segmented' | 'pills' | 'underline' | 'outline' | 'custom';
    layout?: 'auto' | 'stretch';
    showActiveIcon?: boolean;
    tabListClassName?: string;
    panelClassName?: string;
  };

export interface SegmentedTabPanelProps extends React.ComponentPropsWithRef<'div'> {
  id: string;
  tabId?: string;
  active?: boolean;
}

function slugifyTabValue(val: string): string {
  return val
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'tab';
}

function findNextEnabledTabIndex<T extends string>(
  tabs: SegmentedTabItem<T>[],
  startIndex: number,
  step: 1 | -1
): number {
  const count = tabs.length;
  if (count === 0) return -1;
  for (let offset = 1; offset <= count; offset++) {
    const candidate = (startIndex + step * offset + count) % count;
    if (!tabs[candidate]?.disabled) {
      return candidate;
    }
  }
  return -1;
}

export function SegmentedTabPanel({
  id,
  tabId,
  active = true,
  className,
  tabIndex = 0,
  children,
  ref,
  ...props
}: SegmentedTabPanelProps) {
  if (!active) {
    return (
      <div
        ref={ref}
        id={id}
        className={className}
        {...props}
      >
        {children}
      </div>
    );
  }

  return (
    <div
      ref={ref}
      id={id}
      role="tabpanel"
      aria-labelledby={tabId}
      tabIndex={tabIndex}
      className={cn('focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-lg', className)}
      {...props}
    >
      {children}
    </div>
  );
}

export function SegmentedTabs<T extends string = string>(props: SegmentedTabsProps<T>) {
  const {
    tabs,
    value,
    onChange,
    idPrefix,
    panelId,
    size = 'md',
    variant = 'segmented',
    layout = 'auto',
    showActiveIcon,
    tabListClassName,
    className,
    panelClassName,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    ref,
    ...rest
  } = props;

  const shouldShowDefaultActiveIcon =
    showActiveIcon ?? (variant === 'segmented' || variant === 'pills');

  const reactId = useId().replace(/:/g, '');
  const resolvedPrefix = idPrefix || `segmented-${reactId}`;
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const hasInlinePanels = tabs.some((tab) => tab.content !== undefined);
  const sharedPanelId = panelId ?? (hasInlinePanels ? `${resolvedPrefix}-panel` : undefined);

  const activeIndex = tabs.findIndex((tab) => !tab.disabled && tab.value === value);
  const firstEnabledIndex = tabs.findIndex((tab) => !tab.disabled);
  const rovingIndex = activeIndex >= 0 ? activeIndex : firstEnabledIndex;

  const getTabId = (tab: SegmentedTabItem<T>) =>
    tab.id ?? `${resolvedPrefix}-tab-${slugifyTabValue(tab.value)}`;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex = -1;

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      nextIndex = findNextEnabledTabIndex(tabs, currentIndex, 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      nextIndex = findNextEnabledTabIndex(tabs, currentIndex, -1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      nextIndex = tabs.findIndex((t) => !t.disabled);
    } else if (e.key === 'End') {
      e.preventDefault();
      for (let i = tabs.length - 1; i >= 0; i--) {
        if (!tabs[i]?.disabled) {
          nextIndex = i;
          break;
        }
      }
    } else {
      return;
    }

    if (nextIndex >= 0 && tabs[nextIndex] && !tabs[nextIndex].disabled) {
      onChange(tabs[nextIndex].value);
      tabRefs.current[nextIndex]?.focus();
    }
  };

  const sizeStyles = {
    sm:
      variant === 'pills'
        ? 'px-3.5 py-1.5 text-xs'
        : variant === 'underline'
          ? 'py-2 px-3 text-xs'
          : 'px-3 py-1.5 text-xs',
    md:
      variant === 'pills'
        ? 'px-5 py-2.5 text-sm'
        : variant === 'underline'
          ? 'py-3 px-4 text-sm'
          : variant === 'segmented' && layout === 'stretch'
            ? 'py-2 px-3 text-sm'
            : 'px-4 py-2 text-sm',
  };

  const activeTabItem = tabs.find((tab) => tab.value === value) ?? tabs[0];
  const activeTabId = activeTabItem ? getTabId(activeTabItem) : `${resolvedPrefix}-tab-0`;

  const containerStyles =
    variant === 'custom'
      ? ''
      : variant === 'pills'
        ? layout === 'stretch'
          ? 'grid grid-flow-col auto-cols-fr w-full gap-3'
          : 'flex flex-wrap items-center justify-center gap-3'
        : variant === 'underline'
          ? layout === 'stretch'
            ? 'flex w-full border-b border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800'
            : 'flex flex-wrap items-center border-b border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800'
          : variant === 'outline'
            ? layout === 'stretch'
              ? 'grid grid-flow-col auto-cols-fr w-full gap-2 border-b border-gray-200 dark:border-gray-700 pb-3'
              : 'flex flex-wrap gap-2 border-b border-gray-200 dark:border-gray-700 pb-3'
            : layout === 'stretch'
              ? 'grid grid-flow-col auto-cols-fr w-full rounded-xl bg-gray-100 dark:bg-gray-900/70 p-1'
              : 'inline-flex flex-wrap items-center rounded-lg bg-gray-100 dark:bg-gray-800 p-1 border border-gray-200 dark:border-gray-700';

  const tablistElement = (
    <div
      ref={ref}
      role="tablist"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={cn(tabListClassName ?? containerStyles, className)}
      {...rest}
    >
      {tabs.map((tab, index) => {
        const isActive = tab.value === value;
        const tabId = getTabId(tab);
        const targetPanelId = tab.panelId ?? sharedPanelId;

        const tabVariantStyles =
          variant === 'pills'
            ? isActive
              ? 'rounded-full bg-[var(--color-primary,#B91C1C)] text-white shadow-md font-semibold border border-transparent focus-visible:ring-offset-2 forced-colors:outline forced-colors:outline-2'
              : 'rounded-full bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-200 font-semibold border border-transparent hover:bg-stone-200 dark:hover:bg-stone-700 hover:text-stone-900 dark:hover:text-white focus-visible:ring-offset-2'
            : variant === 'underline'
              ? cn(
                layout === 'stretch' && 'flex-1',
                'border-b-2 font-semibold focus-visible:ring-inset',
                isActive
                  ? 'border-primary text-primary bg-gray-50 dark:bg-gray-900/50 forced-colors:outline forced-colors:outline-2'
                  : 'border-transparent text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700/50'
              )
              : variant === 'outline'
                ? isActive
                  ? 'rounded-lg border font-semibold bg-gray-900 text-white border-gray-900 dark:bg-gray-100 dark:text-gray-900 dark:border-gray-100 forced-colors:outline forced-colors:outline-2'
                  : 'rounded-lg border font-semibold bg-white text-gray-700 border-gray-200 hover:bg-gray-50 dark:bg-gray-800 dark:text-gray-200 dark:border-gray-700 dark:hover:bg-gray-700'
                : layout === 'stretch'
                  ? isActive
                    ? 'rounded-lg bg-white dark:bg-gray-800 font-semibold text-gray-900 dark:text-gray-100 shadow-sm forced-colors:outline forced-colors:outline-2'
                    : 'rounded-lg font-medium text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100'
                  : isActive
                    ? 'rounded-md bg-white dark:bg-gray-700 text-primary dark:text-white shadow-sm font-semibold border border-primary/50 underline decoration-2 underline-offset-4 forced-colors:outline forced-colors:outline-2'
                    : 'rounded-md text-gray-600 dark:text-gray-300 font-medium border border-transparent hover:text-gray-900 dark:hover:text-white';

        const badgeStyles = isActive
          ? variant === 'pills'
            ? 'bg-[var(--badge-inverse-bg,#ffffff)] text-[var(--badge-inverse-text,#991b1b)] forced-colors:border forced-colors:border-[ButtonText]'
            : 'bg-[var(--color-primary,#B91C1C)] text-white forced-colors:border forced-colors:border-[ButtonText]'
          : 'bg-stone-200 dark:bg-stone-700 text-stone-800 dark:text-stone-100';

        return (
          <button
            key={tab.value}
            ref={(el) => {
              tabRefs.current[index] = el;
            }}
            id={tabId}
            type="button"
            role="tab"
            aria-selected={isActive}
            aria-controls={targetPanelId}
            aria-label={tab['aria-label']}
            data-testid={tab['data-testid']}
            disabled={tab.disabled}
            tabIndex={tab.disabled ? -1 : index === rovingIndex ? 0 : -1}
            onClick={() => {
              if (!tab.disabled) {
                onChange(tab.value);
              }
            }}
            onPointerEnter={tab.onPointerEnter}
            onMouseEnter={tab.onMouseEnter}
            onFocus={tab.onFocus}
            onKeyDown={(e) => handleKeyDown(e, index)}
            style={tab.style}
            className={
              variant === 'custom'
                ? cn('disabled:opacity-50 disabled:cursor-not-allowed', tab.className)
                : cn(
                  'inline-flex items-center justify-center gap-2 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring,var(--color-primary,#B91C1C))] focus-visible:forced-colors:outline focus-visible:forced-colors:outline-2 disabled:opacity-50 disabled:cursor-not-allowed',
                  sizeStyles[size],
                  tabVariantStyles,
                  tab.className
                )
            }
          >
            {tab.icon !== undefined ? (
              tab.icon
            ) : isActive && shouldShowDefaultActiveIcon ? (
              <Icon
                name="Check"
                className="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
            ) : null}
            {tab.icon !== undefined || tab.count !== undefined || (isActive && shouldShowDefaultActiveIcon) ? (
              <span>{tab.label}</span>
            ) : (
              tab.label
            )}
            {tab.count !== undefined && (
              <span
                data-testid="tab-count-badge"
                className={cn(
                  'text-xs px-2 py-0.5 rounded-full font-semibold leading-tight',
                  badgeStyles
                )}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  if (!hasInlinePanels) {
    return tablistElement;
  }

  return (
    <div className="space-y-4">
      {tablistElement}
      {sharedPanelId && (
        <SegmentedTabPanel
          id={sharedPanelId}
          tabId={activeTabId}
          className={panelClassName}
        >
          {activeTabItem?.content}
        </SegmentedTabPanel>
      )}
    </div>
  );
}
