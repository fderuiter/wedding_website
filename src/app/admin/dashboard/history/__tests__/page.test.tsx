import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import type { BroadcastHistoryItem } from '@/features/broadcast';

expect.extend(toHaveNoViolations);

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

const mockAddToast = jest.fn();
jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({
    confirm: jest.fn().mockResolvedValue(true),
    addToast: mockAddToast,
  }),
}));

const mockRetryBroadcast = jest.fn();
const mockCancelScheduledBroadcast = jest.fn();
const defaultBroadcastHistory: BroadcastHistoryItem[] = [
  {
    id: 'bc-1',
    channel: 'EMAIL' as const,
    subject: 'Schedule Update',
    body: 'Shuttle departs at 4:30 PM',
    sentCount: 2,
    viewedCount: 1,
    totalRecipients: 2,
    failedCount: 0,
    status: 'SENT' as const,
    createdAt: '2026-06-02T15:00:00.000Z',
    recipients: [
      {
        id: 'rec-viewed-1',
        guestName: 'Alice Viewed',
        destination: 'alice@example.com',
        status: 'VIEWED',
        sentAt: '2026-06-02T15:01:00.000Z',
      },
      {
        id: 'rec-sent-2',
        guestName: 'Bob Sent',
        destination: 'bob@example.com',
        status: 'SENT',
        sentAt: '2026-06-02T15:01:05.000Z',
      },
    ],
  },
];
const mockUseAdminBroadcast = jest.fn((_options?: { fetchHistory?: boolean }) => ({
  history: defaultBroadcastHistory,
  loadingHistory: false,
  retryBroadcast: mockRetryBroadcast,
  retrying: false,
  cancelScheduledBroadcast: mockCancelScheduledBroadcast,
  cancelling: false,
}));

jest.mock('@/hooks/admin/useAdminBroadcast', () => ({
  useAdminBroadcast: (options?: { fetchHistory?: boolean }) => mockUseAdminBroadcast(options),
}));

jest.mock('@/features/admin', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));

import { apiClient } from '@/features/admin';
import HistoryTimelinePage from '../page';

describe('HistoryTimelinePage SegmentedTabs accessibility', () => {
  const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockGet.mockResolvedValue([
      {
        id: 'ver-1',
        entityType: 'Schedule',
        author: 'Admin',
        createdAt: '2026-06-01T12:00:00.000Z',
        data: {},
      },
    ]);
  });

  it('exposes tablist, tab, aria-selected, aria-controls, roving tabIndex, tabpanel, and passes jest-axe', async () => {
    const { container } = render(<HistoryTimelinePage />);

    await waitFor(() => {
      expect(screen.getByText('System & Activity History')).toBeInTheDocument();
    });

    const tablist = screen.getByRole('tablist', { name: 'History views' });
    expect(tablist).toBeInTheDocument();

    const snapshotsTab = screen.getByRole('tab', { name: 'Content Snapshots' });
    const broadcastsTab = screen.getByRole('tab', { name: 'Broadcast Delivery Logs' });
    const tabpanel = screen.getByRole('tabpanel');

    expect(snapshotsTab).toHaveAttribute('id', 'history-tab-timeline');
    expect(snapshotsTab).toHaveAttribute('aria-selected', 'true');
    expect(snapshotsTab).toHaveAttribute('aria-controls', 'history-view-panel');
    expect(snapshotsTab).toHaveAttribute('tabIndex', '0');
    expect(snapshotsTab.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();

    expect(broadcastsTab).toHaveAttribute('id', 'history-tab-broadcasts');
    expect(broadcastsTab).toHaveAttribute('aria-selected', 'false');
    expect(broadcastsTab).toHaveAttribute('aria-controls', 'history-view-panel');
    expect(broadcastsTab).toHaveAttribute('tabIndex', '-1');

    expect(tabpanel).toHaveAttribute('id', 'history-view-panel');
    expect(tabpanel).toHaveAttribute('aria-labelledby', 'history-tab-timeline');
    expect(screen.getByText('Schedule')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Change history timeline' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Scrollable table' })).not.toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();

    // Navigate via ArrowRight key to Broadcast Delivery Logs tab
    snapshotsTab.focus();
    fireEvent.keyDown(snapshotsTab, { key: 'ArrowRight' });

    expect(broadcastsTab).toHaveFocus();
    expect(broadcastsTab).toHaveAttribute('aria-selected', 'true');
    expect(broadcastsTab).toHaveAttribute('tabIndex', '0');
    expect(snapshotsTab).toHaveAttribute('aria-selected', 'false');
    expect(snapshotsTab).toHaveAttribute('tabIndex', '-1');
    expect(tabpanel).toHaveAttribute('aria-labelledby', 'history-tab-broadcasts');
    expect(screen.getByText('Schedule Update')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Broadcast message history' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Scrollable table' })).not.toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });

  it('opens directly on Broadcast Delivery Logs tab when ?tab=broadcasts is in the URL', async () => {
    window.history.pushState({}, '', '/admin/dashboard/history?tab=broadcasts');

    try {
      const { container } = render(<HistoryTimelinePage />);

      await waitFor(() => {
        expect(screen.getByText('System & Activity History')).toBeInTheDocument();
      });

      const broadcastsTab = screen.getByRole('tab', { name: 'Broadcast Delivery Logs' });
      const snapshotsTab = screen.getByRole('tab', { name: 'Content Snapshots' });

      expect(broadcastsTab).toHaveAttribute('aria-selected', 'true');
      expect(snapshotsTab).toHaveAttribute('aria-selected', 'false');
      expect(screen.getByText('Schedule Update')).toBeInTheDocument();
      expect(screen.getByText('(1 viewed)')).toBeInTheDocument();

      // Open Broadcast Details modal and verify VIEWED count, VIEWED badge, and per-recipient Resend
      fireEvent.click(screen.getByRole('button', { name: 'Details' }));
      expect(screen.getByText(/Viewed Count:/i).parentElement).toHaveTextContent('Viewed Count: 1');
      expect(screen.getByText('VIEWED')).toBeInTheDocument();

      mockRetryBroadcast.mockResolvedValueOnce({});
      const resendBobBtn = screen.getByRole('button', { name: 'Resend to Bob Sent' });
      fireEvent.click(resendBobBtn);

      await waitFor(() => {
        expect(mockRetryBroadcast).toHaveBeenCalledWith({
          broadcastId: 'bc-1',
          recipientIds: ['rec-sent-2'],
        });
      });

      expect(await axe(container)).toHaveNoViolations();
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('disables broadcast history fetch on timeline tab and enables it when switching to broadcasts tab', async () => {
    render(<HistoryTimelinePage />);

    await waitFor(() => {
      expect(screen.getByText('System & Activity History')).toBeInTheDocument();
    });

    expect(mockUseAdminBroadcast).toHaveBeenLastCalledWith({ fetchHistory: false });

    const broadcastsTab = screen.getByRole('tab', { name: 'Broadcast Delivery Logs' });
    fireEvent.click(broadcastsTab);

    expect(mockUseAdminBroadcast).toHaveBeenLastCalledWith({ fetchHistory: true });
  });

  it('renders Created/Updated and Deleted badges from scoped summary payloads and triggers version restore', async () => {
    const mockPost = apiClient.post as jest.MockedFunction<typeof apiClient.post>;
    mockPost.mockResolvedValueOnce({ success: true });
    mockGet.mockResolvedValueOnce({
      items: [
        {
          id: 'ver-summary-live',
          entityType: 'AppConfig',
          entityId: 'global',
          author: 'Admin',
          createdAt: '2026-06-05T10:00:00.000Z',
          data: {},
        },
        {
          id: 'ver-summary-deleted',
          entityType: 'RegistryItem',
          entityId: 'reg-deleted-1',
          author: 'Admin',
          createdAt: '2026-06-04T09:30:00.000Z',
          data: { deleted: true },
        },
      ],
      pagination: {
        total: 2,
        page: 1,
        limit: 50,
        totalPages: 1,
      },
    });

    const { container } = render(<HistoryTimelinePage />);

    await waitFor(() => {
      expect(screen.getByText('Created/Updated')).toBeInTheDocument();
      expect(screen.getByText('Deleted')).toBeInTheDocument();
    });

    expect(mockGet).toHaveBeenCalledWith('/api/admin/versions?page=1&limit=50');
    expect(await axe(container)).toHaveNoViolations();

    const restoreButtons = screen.getAllByRole('button', { name: /^Restore\b/ });
    expect(restoreButtons).toHaveLength(2);
    expect(restoreButtons[0]).toHaveAccessibleName(/Restore Site Settings/i);
    expect(restoreButtons[1]).toHaveAccessibleName(/Restore Registry Items/i);
    expect(restoreButtons[0].getAttribute('aria-label')).toBeNull();
    expect(restoreButtons[0]).toHaveTextContent(/^Restore/);

    mockGet.mockResolvedValueOnce({ items: [], pagination: { total: 0, page: 1, limit: 50, totalPages: 0 } });
    fireEvent.click(restoreButtons[1]);

    const confirmDialog = await screen.findByRole('alertdialog');
    expect(confirmDialog).toHaveTextContent('Registry Items');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Restore' }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/api/admin/versions/ver-summary-deleted/restore');
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(screen.getByText('No history found.')).toBeInTheDocument();
    });
  });

  it('maps ContentNode:Photo to Photo Gallery, hides Restore on non-restorable batch summaries, and supports canceling the restore Dialog', async () => {
    const mockPost = apiClient.post as jest.MockedFunction<typeof apiClient.post>;
    mockGet.mockResolvedValueOnce({
      items: [
        {
          id: 'ver-photo-legacy',
          entityType: 'ContentNode:Photo',
          entityId: 'photo-1',
          author: 'Admin',
          createdAt: '2026-06-06T12:00:00.000Z',
          data: {},
          restorable: true,
          summaryLabel: 'Sunset Portrait',
        },
        {
          id: 'ver-batch-merge',
          entityType: 'InvitationCode',
          entityId: 'merge_duplicates',
          author: 'Admin',
          createdAt: '2026-06-06T11:00:00.000Z',
          data: {},
          restorable: false,
          summaryLabel: 'Merged 2 duplicates',
        },
      ],
      pagination: {
        total: 2,
        page: 1,
        limit: 50,
        totalPages: 1,
      },
    });

    const { container } = render(<HistoryTimelinePage />);

    await waitFor(() => {
      expect(screen.getByText('Photo Gallery')).toBeInTheDocument();
      expect(screen.getByText('Sunset Portrait')).toBeInTheDocument();
      expect(screen.getByText('Summary only')).toBeInTheDocument();
      expect(screen.getByText('Merged 2 duplicates')).toBeInTheDocument();
    });

    const restoreButtons = screen.getAllByRole('button', { name: /^Restore\b/ });
    expect(restoreButtons).toHaveLength(1);
    expect(restoreButtons[0]).toHaveAccessibleName(/Restore Photo Gallery: Sunset Portrait/i);

    // Open Dialog and cancel — should not call POST restore
    fireEvent.click(restoreButtons[0]);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Photo Gallery');
    expect(dialog).toHaveTextContent('Sunset Portrait');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(mockPost).not.toHaveBeenCalled();

    expect(await axe(container)).toHaveNoViolations();
  });

  it('lazily fetches GET /api/admin/broadcast/[id] on Details click, shows loading state, renders recipients and errors, and refreshes after retry', async () => {
    window.history.pushState({}, '', '/admin/dashboard/history?tab=broadcasts');

    mockUseAdminBroadcast.mockImplementation(() => ({
      history: [
        {
          id: 'bc-lazy-1',
          channel: 'EMAIL' as const,
          subject: 'Reception Reminder',
          body: 'Snippet body',
          sentCount: 1,
          viewedCount: 1,
          totalRecipients: 2,
          failedCount: 1,
          status: 'PARTIALLY_SENT' as const,
          createdAt: '2026-06-02T15:00:00.000Z',
        },
      ],
      loadingHistory: false,
      retryBroadcast: mockRetryBroadcast,
      retrying: false,
      cancelScheduledBroadcast: mockCancelScheduledBroadcast,
      cancelling: false,
    }));

    let resolveDetail!: (_value: unknown) => void;
    const initialDetailPromise = new Promise((resolve) => {
      resolveDetail = resolve;
    });

    let detailFetchCount = 0;
    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/versions')) {
        return Promise.resolve([
          {
            id: 'ver-1',
            entityType: 'Schedule',
            author: 'Admin',
            createdAt: '2026-06-01T12:00:00.000Z',
            data: {},
          },
        ]);
      }
      if (url === '/api/admin/broadcast/bc-lazy-1?page=1&limit=50') {
        detailFetchCount += 1;
        if (detailFetchCount === 1) {
          return initialDetailPromise;
        }
        return Promise.resolve({
          id: 'bc-lazy-1',
          channel: 'EMAIL',
          subject: 'Reception Reminder',
          body: 'Full personalized message body after retry',
          sentCount: 2,
          totalRecipients: 2,
          failedCount: 0,
          status: 'SENT',
          createdAt: '2026-06-02T15:00:00.000Z',
          recipients: [
            {
              id: 'rec-1',
              guestName: 'Maya Lin',
              destination: 'maya@example.com',
              status: 'SENT',
              error: null,
            },
            {
              id: 'rec-2',
              guestName: 'Noah Patel',
              destination: 'noah@example.com',
              status: 'SENT',
              error: null,
            },
          ],
        });
      }
      return Promise.resolve([]);
    });

    try {
      const { container } = render(<HistoryTimelinePage />);

      await waitFor(() => {
        expect(screen.getByText('Reception Reminder')).toBeInTheDocument();
      });

      expect(screen.getByText('(1 viewed)')).toBeInTheDocument();
      const failedCountBadge = screen.getByText('(1 failed)');
      expect(failedCountBadge).toHaveClass('text-red-700');
      expect(failedCountBadge).toHaveClass('dark:text-red-300');
      expect(mockGet).not.toHaveBeenCalledWith('/api/admin/broadcast/bc-lazy-1?page=1&limit=50');

      fireEvent.click(screen.getByRole('button', { name: 'Details' }));

      expect(screen.getByText('Loading recipient delivery statuses...')).toBeInTheDocument();
      expect(mockGet).toHaveBeenCalledWith('/api/admin/broadcast/bc-lazy-1?page=1&limit=50');

      resolveDetail({
        id: 'bc-lazy-1',
        channel: 'EMAIL',
        subject: 'Reception Reminder',
        body: 'Full personalized message body',
        sentCount: 1,
        totalRecipients: 2,
        failedCount: 1,
        status: 'PARTIALLY_SENT',
        createdAt: '2026-06-02T15:00:00.000Z',
        recipients: [
          {
            id: 'rec-2',
            guestName: 'Noah Patel',
            destination: 'noah@example.com',
            status: 'FAILED',
            error: '550 Mailbox unavailable',
          },
          {
            id: 'rec-1',
            guestName: 'Maya Lin',
            destination: 'maya@example.com',
            status: 'SENT',
            error: null,
          },
        ],
      });

      await waitFor(() => {
        expect(screen.getByText('550 Mailbox unavailable')).toBeInTheDocument();
      });
      const recipientError = screen.getByText('550 Mailbox unavailable');
      expect(recipientError).toHaveClass('text-red-700');
      expect(recipientError).toHaveClass('dark:text-red-300');
      expect(screen.getByText('Full personalized message body')).toBeInTheDocument();
      expect(screen.getByText('Noah Patel')).toBeInTheDocument();
      expect(screen.getByText('Maya Lin')).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();

      mockRetryBroadcast.mockResolvedValueOnce({
        id: 'bc-lazy-1',
        status: 'SENT',
        retrySummary: {
          attemptedCount: 1,
          sentCount: 1,
          failedCount: 0,
          missingContactCount: 0,
        },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Retry Undelivered (1)' }));

      await waitFor(() => {
        expect(detailFetchCount).toBe(2);
        expect(screen.getByText('Full personalized message body after retry')).toBeInTheDocument();
      });
      expect(screen.queryByText('550 Mailbox unavailable')).not.toBeInTheDocument();
      expect(mockAddToast).toHaveBeenCalledWith('Retry completed: 1 sent.', 'success');
      expect(screen.getByTestId('retry-outcome-banner')).toHaveTextContent(
        'Retry completed: 1 delivered, 0 failed.'
      );
    } finally {
      mockUseAdminBroadcast.mockReset();
      mockUseAdminBroadcast.mockImplementation(() => ({
        history: defaultBroadcastHistory,
        loadingHistory: false,
        retryBroadcast: mockRetryBroadcast,
        retrying: false,
        cancelScheduledBroadcast: mockCancelScheduledBroadcast,
        cancelling: false,
      }));
      window.history.pushState({}, '', '/');
    }
  });

  it('shows error toast and red inline banner when all retried recipients fail, info toast on mixed outcomes, SENDING recovery controls, and Edit Guest links', async () => {
    window.history.pushState({}, '', '/admin/dashboard/history?tab=broadcasts');

    const interruptedBroadcast: BroadcastHistoryItem = {
      id: 'bc-interrupted',
      channel: 'EMAIL',
      subject: 'Venue Shuttle Schedule Update',
      body: 'Shuttle departs at 4:15 PM',
      sentCount: 1,
      totalRecipients: 4,
      failedCount: 2,
      status: 'SENDING',
      createdAt: '2026-12-07T15:00:00.000Z',
      recipients: [
        {
          id: 'rec-sent',
          guestName: 'Elena Vance',
          destination: 'elena.vance@example.com',
          status: 'SENT',
          error: null,
        },
        {
          id: 'rec-missing',
          guestName: 'Marcus Chen',
          destination: 'Missing Contact Info',
          status: 'FAILED',
          error: 'Missing email address',
        },
        {
          id: 'rec-smtp',
          guestName: 'Priya Patel',
          destination: 'priya@invalid-domain.test',
          status: 'FAILED',
          error: 'SMTP 550 mailbox unavailable',
        },
        {
          id: 'rec-pending',
          guestName: 'David Brooks',
          destination: 'david.brooks@example.com',
          status: 'PENDING',
          error: null,
        },
      ],
    };

    mockUseAdminBroadcast.mockImplementation(() => ({
      history: [interruptedBroadcast],
      loadingHistory: false,
      retryBroadcast: mockRetryBroadcast,
      retrying: false,
      cancelScheduledBroadcast: mockCancelScheduledBroadcast,
      cancelling: false,
    }));

    mockGet.mockImplementation((url: string) => {
      if (url === '/api/admin/broadcast/bc-interrupted?page=1&limit=50') {
        return Promise.resolve(interruptedBroadcast);
      }
      return Promise.resolve([]);
    });

    try {
      const { container } = render(<HistoryTimelinePage />);

      await waitFor(() => {
        expect(screen.getByText('Venue Shuttle Schedule Update')).toBeInTheDocument();
      });

      // Interrupted SENDING broadcast shows bulk recovery button in table
      expect(screen.getByRole('button', { name: 'Retry Undelivered' })).toBeInTheDocument();
      expect(screen.getByText('(1 pending)')).toBeInTheDocument();

      // Open details modal
      fireEvent.click(screen.getByRole('button', { name: 'Details' }));

      // Modal shows Retry Undelivered (3) and Edit Guest links for FAILED rows only
      expect(screen.getByRole('button', { name: 'Retry Undelivered (3)' })).toBeInTheDocument();

      const marcusLink = screen.getByRole('link', { name: 'Edit Guest Marcus Chen' });
      expect(marcusLink).toHaveAttribute(
        'href',
        '/admin/dashboard/invitation-codes?search=Marcus%20Chen'
      );
      const priyaLink = screen.getByRole('link', { name: 'Edit Guest Priya Patel' });
      expect(priyaLink).toHaveAttribute(
        'href',
        '/admin/dashboard/invitation-codes?search=Priya%20Patel'
      );
      expect(screen.queryByRole('link', { name: 'Edit Guest Elena Vance' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Edit Guest David Brooks' })).not.toBeInTheDocument();

      // 1. All-failed retry shows error toast (never success) and alert banner
      mockRetryBroadcast.mockResolvedValueOnce({
        ...interruptedBroadcast,
        status: 'PARTIALLY_SENT',
        retrySummary: {
          attemptedCount: 3,
          sentCount: 0,
          failedCount: 3,
          missingContactCount: 2,
        },
      });

      fireEvent.click(screen.getByRole('button', { name: 'Retry Undelivered (3)' }));

      await waitFor(() => {
        expect(mockAddToast).toHaveBeenCalledWith('Retry failed: 0 sent, 3 failed.', 'error');
      });
      const errorBanner = screen.getByTestId('retry-outcome-banner');
      expect(errorBanner).toHaveAttribute('role', 'alert');
      expect(errorBanner).toHaveTextContent(
        'Retry failed: 0 delivered, 3 failed (2 missing email addresses). Update guest contacts before retrying again.'
      );

      // 2. Mixed retry shows info toast and warning banner
      mockAddToast.mockClear();
      mockRetryBroadcast.mockResolvedValueOnce({
        ...interruptedBroadcast,
        status: 'PARTIALLY_SENT',
        retrySummary: {
          attemptedCount: 3,
          sentCount: 1,
          failedCount: 2,
          missingContactCount: 1,
        },
      });

      fireEvent.click(screen.getByRole('button', { name: 'Retry Undelivered (3)' }));

      await waitFor(() => {
        expect(mockAddToast).toHaveBeenCalledWith('Retry finished: 1 sent, 2 failed.', 'info');
      });
      const mixedBanner = screen.getByTestId('retry-outcome-banner');
      expect(mixedBanner).toHaveAttribute('role', 'status');
      expect(mixedBanner).toHaveTextContent(
        'Retry completed: 1 delivered, 2 failed (1 missing email address). Update guest contacts before retrying again.'
      );

      expect(await axe(container)).toHaveNoViolations();
    } finally {
      mockUseAdminBroadcast.mockReset();
      mockUseAdminBroadcast.mockImplementation(() => ({
        history: defaultBroadcastHistory,
        loadingHistory: false,
        retryBroadcast: mockRetryBroadcast,
        retrying: false,
        cancelScheduledBroadcast: mockCancelScheduledBroadcast,
        cancelling: false,
      }));
      window.history.pushState({}, '', '/');
    }
  });

  it('exposes inline polite role="status" inside the loading table cell when loading broadcast logs and passes jest-axe', async () => {
    mockUseAdminBroadcast.mockImplementation(() => ({
      history: [],
      loadingHistory: true,
      retryBroadcast: mockRetryBroadcast,
      retrying: false,
      cancelScheduledBroadcast: mockCancelScheduledBroadcast,
      cancelling: false,
    }));

    try {
      const { container } = render(<HistoryTimelinePage />);

      await waitFor(() => {
        expect(screen.getByText('System & Activity History')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('tab', { name: 'Broadcast Delivery Logs' }));

      const loadingStatus = await screen.findByRole('status');
      expect(loadingStatus.tagName).toBe('SPAN');
      expect(loadingStatus).toHaveTextContent('Loading broadcast logs...');
      expect(loadingStatus).toHaveAttribute('aria-live', 'polite');
      expect(loadingStatus).toHaveAttribute('aria-atomic', 'true');
      expect(loadingStatus).not.toHaveClass('sr-only');
      expect(loadingStatus.closest('td')).toBeInTheDocument();
      expect(loadingStatus.closest('table')).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      mockUseAdminBroadcast.mockReset();
      mockUseAdminBroadcast.mockImplementation(() => ({
        history: defaultBroadcastHistory,
        loadingHistory: false,
        retryBroadcast: mockRetryBroadcast,
        retrying: false,
        cancelScheduledBroadcast: mockCancelScheduledBroadcast,
        cancelling: false,
      }));
    }
  });

  it('paginates modal recipients with Previous/Next controls, preserves cross-page counts, and clamps page when totalPages shrinks', async () => {
    window.history.pushState({}, '', '/admin/dashboard/history?tab=broadcasts');

    const largeBroadcastSummary = {
      id: 'bc-paged-1',
      channel: 'EMAIL' as const,
      subject: 'Shuttle Buses',
      body: 'Shuttle departs at 4:00 PM',
      sentCount: 95,
      viewedCount: 40,
      totalRecipients: 100,
      failedCount: 3,
      status: 'PARTIALLY_SENT' as const,
      createdAt: '2026-06-05T15:00:00.000Z',
    };

    mockUseAdminBroadcast.mockImplementation(() => ({
      history: [largeBroadcastSummary],
      loadingHistory: false,
      retryBroadcast: mockRetryBroadcast,
      retrying: false,
      cancelScheduledBroadcast: mockCancelScheduledBroadcast,
      cancelling: false,
    }));

    let shrinkAfterRetry = false;
    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/versions')) {
        return Promise.resolve([]);
      }
      if (url === '/api/admin/broadcast/bc-paged-1?page=1&limit=50') {
        return Promise.resolve({
          ...largeBroadcastSummary,
          viewedCount: 40,
          pendingCount: 2,
          failedCount: shrinkAfterRetry ? 0 : 3,
          recipientsPagination: {
            page: 1,
            limit: 50,
            total: shrinkAfterRetry ? 45 : 100,
            totalPages: shrinkAfterRetry ? 1 : 2,
          },
          recipients: [
            {
              id: 'rec-p1',
              guestName: 'Alice PageOne',
              destination: 'alice@example.com',
              status: 'SENT',
              error: null,
            },
          ],
        });
      }
      if (url === '/api/admin/broadcast/bc-paged-1?page=2&limit=50') {
        if (shrinkAfterRetry) {
          return Promise.resolve({
            ...largeBroadcastSummary,
            viewedCount: 40,
            pendingCount: 0,
            failedCount: 0,
            recipientsPagination: {
              page: 2,
              limit: 50,
              total: 45,
              totalPages: 1,
            },
            recipients: [],
          });
        }
        return Promise.resolve({
          ...largeBroadcastSummary,
          viewedCount: 40,
          pendingCount: 2,
          failedCount: 3,
          recipientsPagination: {
            page: 2,
            limit: 50,
            total: 100,
            totalPages: 2,
          },
          recipients: [
            {
              id: 'rec-p2',
              guestName: 'Zoe PageTwo',
              destination: 'zoe@example.com',
              status: 'SENT',
              error: null,
            },
          ],
        });
      }
      return Promise.resolve([]);
    });

    try {
      const { container } = render(<HistoryTimelinePage />);

      await waitFor(() => {
        expect(screen.getByText('Shuttle Buses')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Details' }));

      await waitFor(() => {
        expect(screen.getByText('Alice PageOne')).toBeInTheDocument();
      });

      // Cross-page counts use server-supplied viewedCount (40) and failedCount+pendingCount (3+2=5)
      // even though page 1 only rendered a single SENT row.
      expect(screen.getByText((_, el) => el?.textContent === 'Viewed Count: 40')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Retry Undelivered (5)' })).toBeInTheDocument();

      const paginationControls = screen.getByTestId('recipient-pagination-controls');
      expect(paginationControls).toHaveTextContent('Page 1 of 2 (100 recipients)');
      expect(within(paginationControls).getByRole('button', { name: 'Previous' })).toBeDisabled();
      const nextButton = within(paginationControls).getByRole('button', { name: 'Next' });
      expect(nextButton).toBeEnabled();

      fireEvent.click(nextButton);

      await waitFor(() => {
        expect(screen.getByText('Zoe PageTwo')).toBeInTheDocument();
      });
      expect(mockGet).toHaveBeenCalledWith('/api/admin/broadcast/bc-paged-1?page=2&limit=50');
      expect(screen.getByTestId('recipient-pagination-controls')).toHaveTextContent(
        'Page 2 of 2 (100 recipients)'
      );
      expect(await axe(container)).toHaveNoViolations();

      // Simulate retry shrinking totalPages from 2 -> 1 while viewing page 2
      shrinkAfterRetry = true;
      mockRetryBroadcast.mockResolvedValueOnce({
        ...largeBroadcastSummary,
        failedCount: 0,
        status: 'SENT',
        retrySummary: {
          attemptedCount: 5,
          sentCount: 5,
          failedCount: 0,
          missingContactCount: 0,
        },
      });

      fireEvent.click(screen.getByRole('button', { name: 'Retry Undelivered (5)' }));

      // Modal clamps recipientPage back to page 1 and displays page 1 recipients
      await waitFor(() => {
        expect(screen.getByText('Alice PageOne')).toBeInTheDocument();
      });
      expect(screen.queryByTestId('recipient-pagination-controls')).not.toBeInTheDocument();
    } finally {
      mockUseAdminBroadcast.mockReset();
      mockUseAdminBroadcast.mockImplementation(() => ({
        history: defaultBroadcastHistory,
        loadingHistory: false,
        retryBroadcast: mockRetryBroadcast,
        retrying: false,
        cancelScheduledBroadcast: mockCancelScheduledBroadcast,
        cancelling: false,
      }));
      window.history.pushState({}, '', '/');
    }
  });

  it('resets recipient pagination to page 1 when closing and reopening the same broadcast and keeps previous page data while switching pages', async () => {
    window.history.pushState({}, '', '/admin/dashboard/history?tab=broadcasts');

    const pagedBroadcastSummary = {
      id: 'bc-reopen-1',
      channel: 'EMAIL' as const,
      subject: 'Ceremony Timing',
      body: 'Ceremony begins at 3:00 PM',
      sentCount: 98,
      viewedCount: 30,
      totalRecipients: 100,
      failedCount: 2,
      status: 'PARTIALLY_SENT' as const,
      createdAt: '2026-06-05T15:00:00.000Z',
    };

    mockUseAdminBroadcast.mockImplementation(() => ({
      history: [pagedBroadcastSummary],
      loadingHistory: false,
      retryBroadcast: mockRetryBroadcast,
      retrying: false,
      cancelScheduledBroadcast: mockCancelScheduledBroadcast,
      cancelling: false,
    }));

    let resolvePage2!: (_value: unknown) => void;
    let page2CallCount = 0;

    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/versions')) {
        return Promise.resolve([]);
      }
      if (url === '/api/admin/broadcast/bc-reopen-1?page=1&limit=50') {
        return Promise.resolve({
          ...pagedBroadcastSummary,
          viewedCount: 30,
          pendingCount: 0,
          failedCount: 2,
          recipientsPagination: {
            page: 1,
            limit: 50,
            total: 100,
            totalPages: 2,
          },
          recipients: [
            {
              id: 'rec-reopen-p1',
              guestName: 'Alice ReopenOne',
              destination: 'alice@example.com',
              status: 'SENT',
              error: null,
            },
          ],
        });
      }
      if (url === '/api/admin/broadcast/bc-reopen-1?page=2&limit=50') {
        page2CallCount += 1;
        return new Promise((resolve) => {
          resolvePage2 = resolve;
        });
      }
      return Promise.resolve([]);
    });

    try {
      render(<HistoryTimelinePage />);

      await waitFor(() => {
        expect(screen.getByText('Ceremony Timing')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Details' }));

      await waitFor(() => {
        expect(screen.getByText('Alice ReopenOne')).toBeInTheDocument();
      });

      const paginationControls = screen.getByTestId('recipient-pagination-controls');
      fireEvent.click(within(paginationControls).getByRole('button', { name: 'Next' }));

      // While page 2 is still in-flight, placeholderData keeps page 1 rows and pagination controls mounted
      await waitFor(() => {
        expect(page2CallCount).toBe(1);
      });
      expect(screen.getByText('Alice ReopenOne')).toBeInTheDocument();
      expect(screen.getByTestId('recipient-pagination-controls')).toBeInTheDocument();
      expect(
        within(screen.getByTestId('recipient-pagination-controls')).getByRole('button', { name: 'Next' })
      ).toBeDisabled();

      // Resolve page 2
      await act(async () => {
        resolvePage2({
          ...pagedBroadcastSummary,
          viewedCount: 30,
          pendingCount: 0,
          failedCount: 2,
          recipientsPagination: {
            page: 2,
            limit: 50,
            total: 100,
            totalPages: 2,
          },
          recipients: [
            {
              id: 'rec-reopen-p2',
              guestName: 'Zoe ReopenTwo',
              destination: 'zoe@example.com',
              status: 'SENT',
              error: null,
            },
          ],
        });
      });

      await waitFor(() => {
        expect(screen.getByText('Zoe ReopenTwo')).toBeInTheDocument();
      });
      expect(screen.getByTestId('recipient-pagination-controls')).toHaveTextContent(
        'Page 2 of 2 (100 recipients)'
      );

      // Close modal while on page 2 and reopen the same broadcast
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Details' }));

      await waitFor(() => {
        expect(screen.getByText('Alice ReopenOne')).toBeInTheDocument();
      });
      expect(screen.getByTestId('recipient-pagination-controls')).toHaveTextContent(
        'Page 1 of 2 (100 recipients)'
      );
      expect(page2CallCount).toBe(1);
    } finally {
      mockUseAdminBroadcast.mockReset();
      mockUseAdminBroadcast.mockImplementation(() => ({
        history: defaultBroadcastHistory,
        loadingHistory: false,
        retryBroadcast: mockRetryBroadcast,
        retrying: false,
        cancelScheduledBroadcast: mockCancelScheduledBroadcast,
        cancelling: false,
      }));
      window.history.pushState({}, '', '/');
    }
  });
});
