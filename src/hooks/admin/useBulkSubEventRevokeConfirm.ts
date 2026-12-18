'use client';

import { useCallback, useRef, useState } from 'react';
import { withBasePath } from '@/lib/basePath';

export interface PendingBulkRevoke {
  title: string;
  summary: string;
  warning?: string;
  guestCount: number;
  eventCount: number;
  submittedRsvpCount: number | null;
  confirmLabel?: string;
  confirmingLabel?: string;
  execute: () => Promise<void>;
}

interface OpenBulkRevokeInput {
  title?: string;
  summary: string;
  guestCount: number;
  eventCount: number;
  submittedRsvpCount: number | null;
  warning?: string;
  unavailableScope?: 'selected' | 'matching';
  singleGuest?: boolean;
  confirmLabel?: string;
  confirmingLabel?: string;
  onBeforeOpen?: () => void;
  execute: () => Promise<void>;
}

interface RequestDryRunBulkRevokeInput {
  title?: string;
  summary: string;
  guestCount: number;
  eventCount: number;
  invitationCodeIds: string[];
  subEventIds: string[];
  action?: 'revoke' | 'set';
  confirmLabel?: string;
  confirmingLabel?: string;
  unavailableScope?: 'selected' | 'matching';
  onBeforeOpen?: () => void;
  execute: () => Promise<void>;
}

export function formatEventListLabel(titles: string[]): string {
  if (titles.length === 0) return 'selected events';
  if (titles.length === 1) return titles[0];
  if (titles.length === 2) return `${titles[0]} and ${titles[1]}`;
  return `${titles.slice(0, 2).join(', ')} and ${titles.length - 2} more`;
}

export function buildBulkRevokeWarning(options: {
  submittedRsvpCount: number | null;
  eventCount: number;
  unavailableScope?: 'selected' | 'matching';
  singleGuest?: boolean;
}): string | undefined {
  const { submittedRsvpCount, eventCount, unavailableScope = 'selected', singleGuest = false } = options;

  if (submittedRsvpCount === null) {
    return unavailableScope === 'matching'
      ? 'Submitted RSVP count across all matching guests is currently unavailable.'
      : 'Submitted RSVP count across selected guests is currently unavailable.';
  }

  if (submittedRsvpCount <= 0) {
    return undefined;
  }

  const eventScopeLabel = eventCount === 1 ? 'this event' : 'these events';
  const privateEventLabel = eventCount === 1 ? 'this private event' : 'these private events';

  if (singleGuest) {
    return `This guest has submitted RSVPs for ${submittedRsvpCount} of ${eventScopeLabel}. Revoking access removes their permission to view and manage ${privateEventLabel}.`;
  }

  return `${submittedRsvpCount} ${submittedRsvpCount === 1 ? 'guest has' : 'guests have'} submitted RSVPs for ${eventScopeLabel}. Revoking access removes their permission to view and manage ${privateEventLabel}.`;
}

export function useBulkSubEventRevokeConfirm() {
  const [pendingRevoke, setPendingRevoke] = useState<PendingBulkRevoke | null>(null);
  const [isPreviewingRevoke, setIsPreviewingRevoke] = useState<boolean>(false);
  const [isConfirmingRevoke, setIsConfirmingRevoke] = useState<boolean>(false);

  const isPreviewingRef = useRef(false);
  const isConfirmingRef = useRef(false);

  const openRevokeConfirmation = useCallback((input: OpenBulkRevokeInput) => {
    const warning =
      input.warning !== undefined
        ? input.warning
        : buildBulkRevokeWarning({
          submittedRsvpCount: input.submittedRsvpCount,
          eventCount: input.eventCount,
          unavailableScope: input.unavailableScope,
          singleGuest: input.singleGuest,
        });

    input.onBeforeOpen?.();
    setPendingRevoke({
      title: input.title ?? 'Confirm Bulk Revocation',
      summary: input.summary,
      warning,
      guestCount: input.guestCount,
      eventCount: input.eventCount,
      submittedRsvpCount: input.submittedRsvpCount,
      confirmLabel: input.confirmLabel,
      confirmingLabel: input.confirmingLabel,
      execute: input.execute,
    });
  }, []);

  const requestDryRunRevokeConfirmation = useCallback(
    async (input: RequestDryRunBulkRevokeInput) => {
      if (isPreviewingRef.current || isConfirmingRef.current) {
        return;
      }

      isPreviewingRef.current = true;
      setIsPreviewingRevoke(true);

      let submittedRsvpCount: number | null = null;
      try {
        const res = await fetch(withBasePath('/api/admin/sub-events/access/batch'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            invitationCodeIds: input.invitationCodeIds,
            subEventIds: input.subEventIds,
            action: input.action ?? 'revoke',
            dryRun: true,
          }),
        });

        if (res.ok) {
          const json = await res.json().catch(() => null);
          const rawCount = (json?.data ?? json)?.submittedRsvpCount;
          submittedRsvpCount =
            typeof rawCount === 'number' && Number.isFinite(rawCount) ? rawCount : null;
        }
      } catch {
        submittedRsvpCount = null;
      } finally {
        isPreviewingRef.current = false;
        setIsPreviewingRevoke(false);
      }

      openRevokeConfirmation({
        title: input.title,
        summary: input.summary,
        guestCount: input.guestCount,
        eventCount: input.eventCount,
        submittedRsvpCount,
        unavailableScope: input.unavailableScope,
        confirmLabel: input.confirmLabel,
        confirmingLabel: input.confirmingLabel,
        onBeforeOpen: input.onBeforeOpen,
        execute: input.execute,
      });
    },
    [openRevokeConfirmation]
  );

  const cancelRevoke = useCallback(() => {
    if (isConfirmingRef.current) {
      return;
    }
    setPendingRevoke(null);
  }, []);

  const confirmRevoke = useCallback(async () => {
    if (!pendingRevoke || isConfirmingRef.current) {
      return;
    }
    isConfirmingRef.current = true;
    setIsConfirmingRevoke(true);
    try {
      await pendingRevoke.execute();
    } finally {
      isConfirmingRef.current = false;
      setIsConfirmingRevoke(false);
      setPendingRevoke(null);
    }
  }, [pendingRevoke]);

  return {
    pendingRevoke,
    isPreviewingRevoke,
    isConfirmingRevoke,
    openRevokeConfirmation,
    requestDryRunRevokeConfirmation,
    confirmRevoke,
    cancelRevoke,
  };
}
