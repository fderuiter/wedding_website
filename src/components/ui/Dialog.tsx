'use client';

import React, { createContext, useCallback, useContext, useId, useRef } from 'react';
import { Overlay } from './Overlay';
import { Icon } from './Icon';
import { Heading, type HeadingLevel } from './Layout';
import { EnsureToastProvider, ToastContext, type ToastContextValue } from './ToastProvider';
import { cn } from '@/utils/cn';

export const DEFAULT_CONFIRM_DISCARD_MESSAGE =
  'You have unsaved changes. Are you sure you want to discard them?';

const FallbackToastContext = createContext<ToastContextValue | null>(null);
const DialogRequestCloseContext = createContext<(() => void) | null>(null);

export function useDialogRequestClose(): (() => void) | null {
  return useContext(DialogRequestCloseContext);
}

export function useDirtyConfirmClose(
  isDirty: boolean,
  onClose: () => void,
  confirmDiscardMessage = DEFAULT_CONFIRM_DISCARD_MESSAGE
) {
  const optionalToast = useContext(ToastContext ?? FallbackToastContext);
  const isConfirmingRef = useRef(false);

  return useCallback(() => {
    if (!isDirty) {
      onClose();
      return;
    }
    if (isConfirmingRef.current) {
      return;
    }
    if (optionalToast?.confirm) {
      isConfirmingRef.current = true;
      void optionalToast
        .confirm(confirmDiscardMessage)
        .then((confirmed) => {
          if (confirmed) {
            onClose();
          }
        })
        .finally(() => {
          isConfirmingRef.current = false;
        });
      return;
    }
    onClose();
  }, [isDirty, onClose, confirmDiscardMessage, optionalToast]);
}

export interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  headingLevel?: HeadingLevel;
  description?: React.ReactNode;
  children: React.ReactNode;
  role?: 'dialog' | 'alertdialog';
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  className?: string;
  layoutClassName?: string;
  contentClassName?: string;
  scrollRegion?: boolean;
  showCloseButton?: boolean;
  style?: React.CSSProperties;
  isDirty?: boolean;
  confirmDiscardMessage?: string;
  triggerRef?: React.RefObject<HTMLElement | null>;
  ref?: React.Ref<HTMLDivElement>;
}

function DialogInner({
  isOpen,
  onClose,
  title,
  headingLevel = 'h2',
  description,
  children,
  role = 'dialog',
  'aria-labelledby': ariaLabelledby,
  'aria-describedby': ariaDescribedby,
  className,
  layoutClassName,
  contentClassName,
  scrollRegion = true,
  showCloseButton = false,
  style,
  isDirty = false,
  confirmDiscardMessage = DEFAULT_CONFIRM_DISCARD_MESSAGE,
  triggerRef,
  ref,
}: DialogProps) {
  const defaultId = useId();
  const handleRequestClose = useDirtyConfirmClose(isDirty, onClose, confirmDiscardMessage);

  const finalLabelId = ariaLabelledby || (title ? `dialog-title-${defaultId}` : undefined);
  const finalDescId = ariaDescribedby || (description ? `dialog-desc-${defaultId}` : undefined);

  return (
    <Overlay
      ref={ref}
      isOpen={isOpen}
      onClose={handleRequestClose}
      modal
      allowToastInteraction={role !== 'alertdialog'}
      triggerRef={triggerRef}
      layoutClassName={layoutClassName}
      className={cn(
        'bg-white dark:bg-zinc-900 rounded-lg shadow-[var(--shadow-overlay)] w-full',
        !/\b!?max-w-/.test(className ?? '') && 'max-w-md',
        !/\b!?max-h-/.test(className ?? '') && 'max-h-[calc(100vh-2rem)]',
        'flex flex-col print:max-h-none print:overflow-visible overflow-hidden text-gray-900 dark:text-zinc-50 border',
        className
      )}
      style={{
        backgroundColor: 'var(--dialog-bg, var(--background, #ffffff))',
        borderRadius: 'var(--dialog-border-radius, 0.5rem)',
        boxShadow:
          'var(--dialog-shadow, var(--shadow-overlay, 0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)))',
        borderColor: 'var(--dialog-border-color, var(--color-border, #e5e7eb))',
        ...style,
      }}
    >
      <DialogRequestCloseContext.Provider value={handleRequestClose}>
        <div
          role={role}
          aria-modal="true"
          aria-labelledby={finalLabelId}
          aria-describedby={finalDescId}
          className="w-full min-h-0 flex-1 flex flex-col print:max-h-none"
        >
          {title && (
            <div
              className={cn(
                'shrink-0 px-6 py-4 border-b border-[var(--dialog-border-color,var(--color-border,#e5e7eb))] dark:border-zinc-800',
                showCloseButton && 'flex items-start justify-between gap-3'
              )}
              style={{ color: 'var(--dialog-title-color, inherit)' }}
            >
              {typeof title === 'string' ? (
                <Heading
                  as={headingLevel}
                  variant="none"
                  unstyledColor
                  id={finalLabelId}
                  className="text-lg font-medium leading-tight"
                >
                  {title}
                </Heading>
              ) : (
                <div id={finalLabelId}>{title}</div>
              )}
              {showCloseButton && (
                <button
                  type="button"
                  onClick={handleRequestClose}
                  aria-label="Close dialog"
                  className="w-8 h-8 -mr-1 -mt-0.5 rounded-full text-gray-500 hover:text-gray-700 hover:bg-gray-100 dark:text-zinc-400 dark:hover:text-zinc-200 dark:hover:bg-zinc-800 flex items-center justify-center shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring,var(--color-primary))]"
                >
                  <Icon name="X" size={18} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          <div
            data-scroll-region={scrollRegion ? '' : undefined}
            className={cn(
              scrollRegion && 'min-h-0 flex-1 overflow-y-auto print:overflow-visible',
              contentClassName ?? 'px-6 py-4'
            )}
          >
            {description && (
              <div
                className="mb-3 text-sm text-gray-500 dark:text-zinc-400"
                id={finalDescId}
                style={{ color: 'var(--dialog-desc-color, var(--color-muted-foreground, #6b7280))' }}
              >
                {description}
              </div>
            )}
            {children}
          </div>
        </div>
      </DialogRequestCloseContext.Provider>
    </Overlay>
  );
}

export function Dialog(props: DialogProps) {
  if (props.role === 'alertdialog' || typeof EnsureToastProvider !== 'function') {
    return <DialogInner {...props} />;
  }

  return (
    <EnsureToastProvider>
      <DialogInner {...props} />
    </EnsureToastProvider>
  );
}
