import { act, renderHook } from '@testing-library/react';
import {
  buildBulkRevokeWarning,
  formatEventListLabel,
  useBulkSubEventRevokeConfirm,
} from '@/hooks/admin/useBulkSubEventRevokeConfirm';

describe('formatEventListLabel', () => {
  it('formats 0, 1, 2, and 3+ event titles cleanly', () => {
    expect(formatEventListLabel([])).toBe('selected events');
    expect(formatEventListLabel(['Rehearsal Dinner'])).toBe('Rehearsal Dinner');
    expect(formatEventListLabel(['Rehearsal Dinner', 'Welcome Brunch'])).toBe(
      'Rehearsal Dinner and Welcome Brunch'
    );
    expect(
      formatEventListLabel(['Rehearsal Dinner', 'Welcome Brunch', 'After Party', 'Farewell Tea'])
    ).toBe('Rehearsal Dinner, Welcome Brunch and 2 more');
  });
});

describe('buildBulkRevokeWarning', () => {
  it('returns undefined when submittedRsvpCount is 0', () => {
    expect(buildBulkRevokeWarning({ submittedRsvpCount: 0, eventCount: 2 })).toBeUndefined();
  });

  it('returns singular and plural RSVP warnings for selected guests and single-guest row revoke', () => {
    expect(buildBulkRevokeWarning({ submittedRsvpCount: 1, eventCount: 1 })).toBe(
      '1 guest has submitted RSVPs for this event. Revoking access removes their permission to view and manage this private event.'
    );
    expect(buildBulkRevokeWarning({ submittedRsvpCount: 2, eventCount: 2 })).toBe(
      '2 guests have submitted RSVPs for these events. Revoking access removes their permission to view and manage these private events.'
    );
    expect(
      buildBulkRevokeWarning({ submittedRsvpCount: 2, eventCount: 2, singleGuest: true })
    ).toBe(
      'This guest has submitted RSVPs for 2 of these events. Revoking access removes their permission to view and manage these private events.'
    );
  });

  it('returns scope-appropriate unavailability notices when submittedRsvpCount is null', () => {
    expect(
      buildBulkRevokeWarning({
        submittedRsvpCount: null,
        eventCount: 1,
        unavailableScope: 'selected',
      })
    ).toBe('Submitted RSVP count across selected guests is currently unavailable.');

    expect(
      buildBulkRevokeWarning({
        submittedRsvpCount: null,
        eventCount: 1,
        unavailableScope: 'matching',
      })
    ).toBe('Submitted RSVP count across all matching guests is currently unavailable.');
  });
});

describe('useBulkSubEventRevokeConfirm', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('opens synchronously with openRevokeConfirmation and cancels cleanly', () => {
    const execute = jest.fn().mockResolvedValue(undefined);
    const onBeforeOpen = jest.fn();

    const { result } = renderHook(() => useBulkSubEventRevokeConfirm());

    act(() => {
      result.current.openRevokeConfirmation({
        summary: 'Revoke Rehearsal Dinner access (1 event) for 2 selected guests?',
        guestCount: 2,
        eventCount: 1,
        submittedRsvpCount: 1,
        onBeforeOpen,
        execute,
      });
    });

    expect(onBeforeOpen).toHaveBeenCalledTimes(1);
    expect(result.current.pendingRevoke).not.toBeNull();
    expect(result.current.pendingRevoke?.title).toBe('Confirm Bulk Revocation');
    expect(result.current.pendingRevoke?.warning).toMatch(/1 guest has submitted RSVPs/i);

    act(() => {
      result.current.cancelRevoke();
    });

    expect(result.current.pendingRevoke).toBeNull();
    expect(execute).not.toHaveBeenCalled();
  });

  it('posts dryRun: true preview, prevents duplicate previews, and populates submittedRsvpCount', async () => {
    let resolveFetch!: (value: unknown) => void;
    const fetchMock = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const execute = jest.fn().mockResolvedValue(undefined);
    const onBeforeOpen = jest.fn();

    const { result } = renderHook(() => useBulkSubEventRevokeConfirm());

    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.requestDryRunRevokeConfirmation({
        summary: 'Revoke Rehearsal Dinner access (1 event) for 3 selected guests?',
        guestCount: 3,
        eventCount: 1,
        invitationCodeIds: ['c1', 'c2', 'c3'],
        subEventIds: ['se-1'],
        onBeforeOpen,
        execute,
      });
    });

    expect(result.current.isPreviewingRevoke).toBe(true);
    expect(onBeforeOpen).not.toHaveBeenCalled();

    // Second concurrent preview request should be ignored
    await act(async () => {
      await result.current.requestDryRunRevokeConfirmation({
        summary: 'Duplicate',
        guestCount: 3,
        eventCount: 1,
        invitationCodeIds: ['c1', 'c2', 'c3'],
        subEventIds: ['se-1'],
        execute,
      });
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFetch({
        ok: true,
        json: async () => ({ success: true, data: { submittedRsvpCount: 2 } }),
      });
      await firstPromise;
    });

    expect(result.current.isPreviewingRevoke).toBe(false);
    expect(onBeforeOpen).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/admin/sub-events/access/batch',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          invitationCodeIds: ['c1', 'c2', 'c3'],
          subEventIds: ['se-1'],
          action: 'revoke',
          dryRun: true,
        }),
      })
    );
    expect(result.current.pendingRevoke?.submittedRsvpCount).toBe(2);
    expect(result.current.pendingRevoke?.warning).toMatch(/2 guests have submitted RSVPs/i);
  });

  it('shows fallback unavailability notice when dryRun preview fails', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'Internal Server Error' }),
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useBulkSubEventRevokeConfirm());

    await act(async () => {
      await result.current.requestDryRunRevokeConfirmation({
        summary: 'Revoke Rehearsal Dinner access (1 event) for 2 selected guests?',
        guestCount: 2,
        eventCount: 1,
        invitationCodeIds: ['c1', 'c2'],
        subEventIds: ['se-1'],
        execute: jest.fn().mockResolvedValue(undefined),
      });
    });

    expect(result.current.pendingRevoke?.submittedRsvpCount).toBeNull();
    expect(result.current.pendingRevoke?.warning).toBe(
      'Submitted RSVP count across selected guests is currently unavailable.'
    );
  });

  it('locks confirmation and ignores cancelRevoke and duplicate confirmRevoke while executing', async () => {
    let resolveExecute!: () => void;
    const execute = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveExecute = resolve;
        })
    );

    const { result } = renderHook(() => useBulkSubEventRevokeConfirm());

    act(() => {
      result.current.openRevokeConfirmation({
        summary: 'Revoke Rehearsal Dinner access (1 event) for 2 selected guests?',
        guestCount: 2,
        eventCount: 1,
        submittedRsvpCount: 0,
        execute,
      });
    });

    let confirmPromise!: Promise<void>;
    act(() => {
      confirmPromise = result.current.confirmRevoke();
    });

    expect(result.current.isConfirmingRevoke).toBe(true);

    // Attempt to cancel or re-confirm while in-flight
    act(() => {
      result.current.cancelRevoke();
      void result.current.confirmRevoke();
    });

    expect(result.current.pendingRevoke).not.toBeNull();
    expect(execute).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveExecute();
      await confirmPromise;
    });

    expect(result.current.isConfirmingRevoke).toBe(false);
    expect(result.current.pendingRevoke).toBeNull();
  });

  it('forwards action set and custom confirm/confirming labels in requestDryRunRevokeConfirmation', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: { submittedRsvpCount: 1 } }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = renderHook(() => useBulkSubEventRevokeConfirm());

    await act(async () => {
      await result.current.requestDryRunRevokeConfirmation({
        action: 'set',
        title: 'Confirm Replace Sub-Event Access',
        summary: 'Replace private sub-event access for 2 selected guests?',
        guestCount: 2,
        eventCount: 1,
        invitationCodeIds: ['c1', 'c2'],
        subEventIds: ['se-1'],
        confirmLabel: 'Confirm Replace',
        confirmingLabel: 'Replacing...',
        execute: jest.fn().mockResolvedValue(undefined),
      });
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/admin/sub-events/access/batch',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          invitationCodeIds: ['c1', 'c2'],
          subEventIds: ['se-1'],
          action: 'set',
          dryRun: true,
        }),
      })
    );
    expect(result.current.pendingRevoke?.confirmLabel).toBe('Confirm Replace');
    expect(result.current.pendingRevoke?.confirmingLabel).toBe('Replacing...');
    expect(result.current.pendingRevoke?.submittedRsvpCount).toBe(1);
  });
});
