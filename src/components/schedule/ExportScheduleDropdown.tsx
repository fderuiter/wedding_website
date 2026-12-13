'use client';

import React, { useId, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import { useMenuPopup } from '@/hooks/useMenuPopup';
import { useMenuNavigation } from '@/hooks/useMenuNavigation';
import { downloadExportBlob } from '@/utils/exportDownload';

export interface ExportScheduleDropdownProps {
  totalEventCount: number;
  showAttendingOption: boolean;
  className?: string;
  menuAlign?: 'left' | 'right' | 'responsive-right';
}

export default function ExportScheduleDropdown({
  totalEventCount,
  showAttendingOption,
  className = '',
  menuAlign = 'left',
}: ExportScheduleDropdownProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [downloadingScope, setDownloadingScope] = useState<'all' | 'attending' | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const toast = useOptionalToast();
  const instanceId = useId().replace(/:/g, '');
  const triggerId = `export-schedule-trigger-${instanceId}`;
  const menuId = `export-schedule-menu-${instanceId}`;

  const { menuRef: overlayRef } = useMenuPopup(
    isOpen,
    () => {
      setIsOpen(false);
    },
    { triggerRef }
  );

  const { handleMenuKeyDown } = useMenuNavigation(overlayRef);

  const handleToggle = () => {
    setIsOpen((prev) => !prev);
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
      }
    }
  };

  const handleDownload = async (scope: 'all' | 'attending') => {
    setIsOpen(false);
    triggerRef.current?.focus();
    setDownloadingScope(scope);

    const url = `/api/schedule/ics?scope=${scope}`;
    const fallbackFilename =
      scope === 'attending' ? 'my-attending-events.ics' : 'wedding-schedule.ics';
    const successMessage =
      scope === 'attending'
        ? 'Your attending events (.ics) downloaded.'
        : 'Full wedding schedule (.ics) downloaded.';

    try {
      await downloadExportBlob(url, fallbackFilename);
      toast?.addToast(successMessage, 'success');
    } catch (err: unknown) {
      toast?.addToast(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to download calendar schedule.',
        'error'
      );
    } finally {
      setDownloadingScope(null);
    }
  };

  const fullScheduleSubtitle =
    totalEventCount === 1
      ? 'All 1 wedding event'
      : `All ${totalEventCount} wedding events`;

  const menuAlignClasses =
    menuAlign === 'right'
      ? 'origin-top-right right-0'
      : menuAlign === 'responsive-right'
        ? 'origin-top-left left-0 sm:origin-top-right sm:left-auto sm:right-0'
        : 'origin-top-left left-0';

  return (
    <div
      className={`relative inline-block text-left ${className}`}
      data-testid="export-schedule-dropdown"
    >
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        data-testid="export-schedule-trigger"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        disabled={downloadingScope !== null}
        onClick={handleToggle}
        onKeyDown={handleTriggerKeyDown}
        className="inline-flex items-center gap-2 min-h-11 bg-white dark:bg-zinc-900 hover:bg-gray-50 dark:hover:bg-zinc-800 text-[var(--color-primary-text)] border border-[var(--color-primary-text)]/35 text-sm font-medium px-4 py-2 rounded-lg shadow-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
      >
        <Icon name="Calendar" className="w-4 h-4 shrink-0" />
        <span>{downloadingScope ? 'Exporting...' : 'Export Schedule'}</span>
        <Icon
          name="ChevronDown"
          className={`w-4 h-4 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen && (
        <div
          ref={overlayRef}
          className={`${menuAlignClasses} absolute mt-2 w-60 max-w-[calc(100vw-2rem)] bg-white dark:bg-zinc-900 rounded-xl shadow-lg border border-gray-200 dark:border-zinc-700 py-1.5 z-20 text-left`}
        >
          <div
            id={menuId}
            role="menu"
            aria-label="Export Schedule Options"
            aria-orientation="vertical"
            aria-labelledby={triggerId}
          >
            <button
              type="button"
              role="menuitem"
              data-testid="export-schedule-all-option"
              onClick={() => void handleDownload('all')}
              onKeyDown={handleMenuKeyDown}
              className="block w-full text-left px-4 py-2.5 hover:bg-gray-50 dark:hover:bg-zinc-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:bg-gray-50 dark:focus:bg-zinc-800 transition-colors"
            >
              <div className="text-sm font-medium text-gray-900 dark:text-zinc-100">
                Full Schedule (.ics)
              </div>
              <div className="text-xs text-gray-600 dark:text-zinc-400 mt-0.5">
                {fullScheduleSubtitle}
              </div>
            </button>

            {showAttendingOption && (
              <>
                <div className="border-t border-gray-100 dark:border-zinc-800 my-0.5" />
                <button
                  type="button"
                  role="menuitem"
                  data-testid="export-schedule-attending-option"
                  onClick={() => void handleDownload('attending')}
                  onKeyDown={handleMenuKeyDown}
                  className="block w-full text-left px-4 py-2.5 hover:bg-gray-50 dark:hover:bg-zinc-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus:bg-gray-50 dark:focus:bg-zinc-800 transition-colors"
                >
                  <div className="text-sm font-medium text-gray-900 dark:text-zinc-100">
                    My Attending Events (.ics)
                  </div>
                  <div className="text-xs text-gray-600 dark:text-zinc-400 mt-0.5">
                    Confirmed RSVPs only
                  </div>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
