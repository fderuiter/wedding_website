'use client';

import React, { useEffect, useId, useRef } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import type { PendingBulkRevoke } from '@/hooks/admin/useBulkSubEventRevokeConfirm';

interface BulkRevokeConfirmDialogProps {
  pendingRevoke: PendingBulkRevoke | null;
  isConfirming: boolean;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}

export function BulkRevokeConfirmDialog({
  pendingRevoke,
  isConfirming,
  onCancel,
  onConfirm,
  returnFocusRef,
}: BulkRevokeConfirmDialogProps) {
  const isOpen = Boolean(pendingRevoke);
  const descriptionId = useId();
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const cancelButton = cancelButtonRef.current;
    if (cancelButton && document.activeElement !== cancelButton) {
      cancelButton.focus();
    }
  }, [isOpen]);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {
        if (!isConfirming) {
          onCancel();
        }
      }}
      role="alertdialog"
      title={pendingRevoke?.title ?? 'Confirm Bulk Revocation'}
      aria-describedby={isOpen ? descriptionId : undefined}
      triggerRef={returnFocusRef}
      className="max-w-[460px] w-full"
    >
      <div className="space-y-4">
        <div id={descriptionId} className="space-y-3">
          {pendingRevoke?.summary && (
            <p className="text-sm leading-relaxed text-gray-700 dark:text-zinc-300">
              {pendingRevoke.summary}
            </p>
          )}

          {pendingRevoke?.warning && (
            <div className="rounded-lg border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/40 p-3.5 text-amber-950 dark:text-amber-100 flex items-start gap-3">
              <Icon
                name="AlertTriangle"
                size={18}
                className="shrink-0 mt-0.5 text-amber-700 dark:text-amber-300"
                aria-hidden="true"
              />
              <p className="text-xs sm:text-sm leading-relaxed">
                {pendingRevoke.warning}
              </p>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 pt-2 border-t border-gray-200 dark:border-zinc-800">
          <Button
            ref={cancelButtonRef}
            type="button"
            variant="outline"
            disabled={isConfirming}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="danger"
            busy={isConfirming}
            disabled={isConfirming}
            onClick={() => {
              void onConfirm();
            }}
          >
            {isConfirming
              ? (pendingRevoke?.confirmingLabel ?? 'Revoking...')
              : (pendingRevoke?.confirmLabel ?? 'Confirm Revoke')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
