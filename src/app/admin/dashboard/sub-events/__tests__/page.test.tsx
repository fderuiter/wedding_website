import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import type { ProfilerOnRenderCallback } from 'react';
import { axe, toHaveNoViolations } from 'jest-axe';
import SubEventsMatrixPage from '../page';
import SubEventsMatrixClient from '../SubEventsMatrixClient';
import { useToast } from '@/components/ui/ToastProvider';
import { formatSubEventSchedule } from '@/utils/dateTime';

expect.extend(toHaveNoViolations);

jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: jest.fn(),
}));

jest.mock('@/utils/dateTime', () => {
  const actual = jest.requireActual<typeof import('@/utils/dateTime')>('@/utils/dateTime');
  return {
    ...actual,
    formatSubEventSchedule: jest.fn(actual.formatSubEventSchedule),
  };
});

describe('SubEventsMatrixPage', () => {
  const mockAddToast = jest.fn();

  const mockMatrixData = {
    subEvents: [
      { id: 'se-rehearsal', title: 'Rehearsal Dinner', isPrivate: true, category: 'Dining' },
      { id: 'se-ceremony', title: 'Main Ceremony', isPrivate: false, category: 'Main' },
    ],
    invitationCodes: [
      {
        id: 'inv-1',
        code: 'BRIDAL01',
        guestName: 'Alice Smith',
        householdName: 'Smith Family',
        partyGroup: 'Bridal Party',
        partyTags: ['Bridal Party', 'VIP'],
        allowedSubEventIds: ['se-rehearsal'],
      },
      {
        id: 'inv-2',
        code: 'GUEST02',
        guestName: 'Bob Jones',
        householdName: 'Jones Household',
        partyGroup: 'Friends',
        partyTags: ['Friends'],
        allowedSubEventIds: [],
      },
    ],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (useToast as jest.Mock).mockReturnValue({
      addToast: mockAddToast,
    });

    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url.startsWith('/api/admin/sub-events/access') && (!options || !options.method || options.method === 'GET')) {
        const parsedUrl = new URL(url, 'http://localhost:3000');
        const search = parsedUrl.searchParams.get('search') || '';
        const partyTag = parsedUrl.searchParams.get('partyTag') || '';

        let filteredCodes = mockMatrixData.invitationCodes;
        if (search) {
          filteredCodes = filteredCodes.filter(c => c.guestName.toLowerCase().includes(search.toLowerCase()));
        }
        if (partyTag && partyTag !== 'all') {
          filteredCodes = filteredCodes.filter(c => c.partyTags?.includes(partyTag));
        }

        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            success: true,
            data: {
              subEvents: mockMatrixData.subEvents,
              invitationCodes: filteredCodes,
              pagination: { total: filteredCodes.length, page: 1, limit: 25, totalPages: 1 },
              filterOptions: { partyTags: ['Bridal Party', 'VIP', 'Friends'], partyGroups: ['Bridal Party', 'Friends'], householdNames: ['Smith Family', 'Jones Household'] },
            },
          }),
        });
      }
      if (url === '/api/admin/sub-events/access' && options?.method === 'PUT') {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ success: true }),
        });
      }
      if (url === '/api/admin/sub-events/access/batch' && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ success: true, data: { count: 2 } }),
        });
      }
      if (url === '/api/admin/sub-events' && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ success: true, data: { id: 'se-new', title: 'After Party' } }),
        });
      }
      return Promise.resolve({ ok: false });
    }) as any;
  });

  test('renders page heading, filters, and access matrix table', async () => {
    render(<SubEventsMatrixPage />);

    expect(screen.getByText(/Sub-Events Access Matrix/i)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
      expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    });

    const table = screen.getByRole('table', { name: 'Sub-events access matrix' });
    expect(table).toBeInTheDocument();
    expect(within(table).getByText('Rehearsal Dinner')).toBeInTheDocument();
    expect(within(table).getByText('Main Ceremony')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Scrollable table' })).not.toBeInTheDocument();

    const accessGetCalls = (global.fetch as jest.Mock).mock.calls.filter(
      ([url, opts]) =>
        typeof url === 'string' &&
        url.startsWith('/api/admin/sub-events/access?') &&
        (!opts || !opts.method || opts.method === 'GET')
    );
    expect(accessGetCalls.length).toBeGreaterThanOrEqual(1);
    expect(accessGetCalls[0][0]).toContain('includeAllAllowedIds=false');
  });

  test('filters guests when search query is typed', async () => {
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText(/Search guest, code, household/i);
    fireEvent.change(searchInput, { target: { value: 'Alice' } });

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
      expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    });
  });

  test('debounces rapid 7-character search typing to send 1 matrix request after 250ms pause', async () => {
    jest.useFakeTimers();
    try {
      render(<SubEventsMatrixPage />);

      await waitFor(() => {
        expect(screen.getByText('Alice Smith')).toBeInTheDocument();
      });

      const countAccessGets = () =>
        (global.fetch as jest.Mock).mock.calls.filter(
          ([url, opts]) =>
            typeof url === 'string' &&
            url.startsWith('/api/admin/sub-events/access?') &&
            (!opts || !opts.method || opts.method === 'GET')
        ).length;

      expect(countAccessGets()).toBe(1);

      const searchInput = screen.getByPlaceholderText(/Search guest, code, household/i);
      const strokes = ['B', 'Br', 'Bri', 'Brid', 'Brida', 'Bridal', 'Bridal0'];

      for (const stroke of strokes) {
        fireEvent.change(searchInput, { target: { value: stroke } });
        expect(searchInput).toHaveValue(stroke);
        act(() => {
          jest.advanceTimersByTime(100);
        });
      }

      // Still within 250ms of the final keystroke -> zero additional requests sent during typing
      expect(countAccessGets()).toBe(1);

      // Advance past the remaining 150ms of the 250ms debounce window
      act(() => {
        jest.advanceTimersByTime(160);
      });

      await waitFor(() => {
        expect(countAccessGets()).toBe(2);
      });

      const accessGetCalls = (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) =>
          typeof url === 'string' &&
          url.startsWith('/api/admin/sub-events/access?') &&
          (!opts || !opts.method || opts.method === 'GET')
      );
      expect(accessGetCalls[1][0]).toContain('search=Bridal0');
      expect(accessGetCalls[1][0]).toContain('page=1');
    } finally {
      jest.useRealTimers();
    }
  });

  test('Clear Filters immediately resets search and filter selections and fetches page one without waiting for debounce', async () => {
    jest.useFakeTimers();
    try {
      render(<SubEventsMatrixPage />);

      await waitFor(() => {
        expect(screen.getByText('Alice Smith')).toBeInTheDocument();
      });

      const getAccessUrls = () =>
        (global.fetch as jest.Mock).mock.calls
          .filter(
            ([url, opts]) =>
              typeof url === 'string' &&
              url.startsWith('/api/admin/sub-events/access?') &&
              (!opts || !opts.method || opts.method === 'GET')
          )
          .map(([url]) => url as string);

      // Select a tag filter and type a search query, let debounce settle
      fireEvent.change(screen.getByLabelText('Filter by Party Tag'), {
        target: { value: 'Bridal Party' },
      });
      const searchInput = screen.getByPlaceholderText(/Search guest, code, household/i);
      fireEvent.change(searchInput, { target: { value: 'Alice' } });
      act(() => {
        jest.advanceTimersByTime(250);
      });

      await waitFor(() => {
        const urls = getAccessUrls();
        expect(urls[urls.length - 1]).toContain('search=Alice');
        expect(urls[urls.length - 1]).toContain('partyTag=Bridal+Party');
      });

      const countBeforeClear = getAccessUrls().length;

      // Click Clear Filters -> must reset immediately and fetch page 1 without advancing timers!
      fireEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));

      expect(searchInput).toHaveValue('');
      expect(screen.getByLabelText('Filter by Party Tag')).toHaveValue('all');

      await waitFor(() => {
        expect(getAccessUrls().length).toBe(countBeforeClear + 1);
      });

      const clearedUrl = getAccessUrls()[getAccessUrls().length - 1];
      expect(clearedUrl).toContain('page=1');
      expect(clearedUrl).not.toContain('search=');
      expect(clearedUrl).not.toContain('partyTag=');

      // Also verify Clear Filters fetches page 1 immediately when clicked while a search debounce is still pending
      fireEvent.change(searchInput, { target: { value: 'Bob' } });
      const countWhilePending = getAccessUrls().length;
      fireEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));

      expect(searchInput).toHaveValue('');
      await waitFor(() => {
        expect(getAccessUrls().length).toBe(countWhilePending + 1);
      });
      expect(getAccessUrls()[getAccessUrls().length - 1]).toContain('page=1');
      expect(getAccessUrls()[getAccessUrls().length - 1]).not.toContain('search=');
    } finally {
      jest.useRealTimers();
    }
  });

  test('bulk column actions apply the current search input value even if the debounce timer is still pending', async () => {
    jest.useFakeTimers();
    try {
      render(<SubEventsMatrixPage />);

      await waitFor(() => {
        expect(screen.getByText('Alice Smith')).toBeInTheDocument();
      });

      const searchInput = screen.getByPlaceholderText(/Search guest, code, household/i);
      fireEvent.change(searchInput, { target: { value: 'Alice' } });

      // Only 50ms elapsed (< 250ms debounce still pending!) -> click column Grant All immediately
      act(() => {
        jest.advanceTimersByTime(50);
      });
      const grantAllBtn = screen.getByTitle(/Grant Rehearsal Dinner access to all 2 matching guests/i);
      fireEvent.click(grantAllBtn);

      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/sub-events/access/batch',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            subEventIds: ['se-rehearsal'],
            action: 'grant',
            search: 'Alice',
          }),
        })
      );

      await waitFor(() => {
        expect(mockAddToast).toHaveBeenCalledWith(
          'Access granted for column across matching guests.',
          'success'
        );
        expect(screen.getByText('Alice Smith')).toBeInTheDocument();
        expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  test('filters guests by selected party tag', async () => {
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    const tagSelect = screen.getByLabelText('Filter by Party Tag');
    fireEvent.change(tagSelect, { target: { value: 'Bridal Party' } });

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
      expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    });
  });

  test('toggles single sub-event cell access for a guest', async () => {
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    });

    const bobCheckbox = screen.getByLabelText('Toggle access for Rehearsal Dinner on Bob Jones');
    expect(bobCheckbox).not.toBeChecked();

    fireEvent.click(bobCheckbox);

    expect(global.fetch).toHaveBeenCalledWith('/api/admin/sub-events/access/batch', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        invitationCodeIds: ['inv-2'],
        subEventIds: ['se-rehearsal'],
        action: 'grant',
      }),
    }));

    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith('Sub-event access updated.', 'success');
    });
  });

  test('executes column bulk toggle grant to all guests', async () => {
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    const grantAllBtn = screen.getByTitle(/Grant Rehearsal Dinner access to all 2 matching guests/i);
    fireEvent.click(grantAllBtn);

    expect(global.fetch).toHaveBeenCalledWith('/api/admin/sub-events/access/batch', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        subEventIds: ['se-rehearsal'],
        action: 'grant',
      }),
    }));

    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith(
        'Access granted for column across matching guests.',
        'success'
      );
    });
  });

  test('opens create sub-event modal and submits new sub-event', async () => {
    render(<SubEventsMatrixPage />);

    const createBtn = screen.getByRole('button', { name: /\+ Create New Sub-Event/i });
    fireEvent.click(createBtn);

    expect(screen.getByRole('heading', { name: /Create New Sub-Event/i })).toBeInTheDocument();

    const titleInput = screen.getByPlaceholderText(/e\.g\. Rehearsal Dinner/i);
    fireEvent.change(titleInput, { target: { value: 'After Party' } });

    const submitBtn = screen.getByRole('button', { name: /Create Sub-Event/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith('/api/admin/sub-events', expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"title":"After Party"'),
      }));
      expect(mockAddToast).toHaveBeenCalledWith('Sub-event created successfully!', 'success');
    });
  });

  test('validates startTime and endTime in sub-event modal before submitting', async () => {
    render(<SubEventsMatrixPage />);

    fireEvent.click(screen.getByRole('button', { name: /\+ Create New Sub-Event/i }));

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Rehearsal Dinner/i), {
      target: { value: 'Cocktail Hour' },
    });
    fireEvent.change(screen.getByLabelText('Start Time (Optional)'), {
      target: { value: '2026-09-19T18:00' },
    });
    fireEvent.change(screen.getByLabelText('End Time (Optional)'), {
      target: { value: '2026-09-19T16:30' },
    });

    expect(screen.getByRole('alert')).toHaveTextContent('End time cannot precede start time.');

    fireEvent.click(screen.getByRole('button', { name: /Create Sub-Event/i }));
    expect(global.fetch).not.toHaveBeenCalledWith('/api/admin/sub-events', expect.anything());

    fireEvent.change(screen.getByLabelText('End Time (Optional)'), {
      target: { value: '2026-09-19T19:30' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Create Sub-Event/i }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/sub-events',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"startTime":'),
        })
      );
    });
  });

  test('edits a sub-event from matrix column header and updates header title and schedule', async () => {
    const baseFetch = global.fetch as jest.Mock;
    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url === '/api/admin/sub-events/se-rehearsal' && options?.method === 'PUT') {
        const body = JSON.parse(options.body);
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                id: 'se-rehearsal',
                ...body,
              },
            }),
        });
      }
      return baseFetch(url, options);
    }) as any;

    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Edit sub-event Rehearsal Dinner' }));

    expect(screen.getByRole('heading', { name: 'Edit Sub-Event' })).toBeInTheDocument();
    const titleInput = screen.getByLabelText('Title *');
    expect(titleInput).toHaveValue('Rehearsal Dinner');

    fireEvent.change(titleInput, { target: { value: 'Rehearsal Dinner & Toasts' } });
    fireEvent.change(screen.getByLabelText('Start Time (Optional)'), {
      target: { value: '2026-09-18T18:00' },
    });
    fireEvent.change(screen.getByLabelText('End Time (Optional)'), {
      target: { value: '2026-09-18T21:00' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/sub-events/se-rehearsal',
        expect.objectContaining({
          method: 'PUT',
          body: expect.stringContaining('"title":"Rehearsal Dinner & Toasts"'),
        })
      );
      expect(mockAddToast).toHaveBeenCalledWith('Sub-event updated successfully.', 'success');
      const table = screen.getByRole('table', { name: 'Sub-events access matrix' });
      expect(within(table).getByText('Rehearsal Dinner & Toasts')).toBeInTheDocument();
      expect(screen.getByTestId('sub-event-schedule-se-rehearsal')).toBeInTheDocument();
    });
  });

  test('deletes a sub-event from matrix column header only after confirmation', async () => {
    const baseFetch = global.fetch as jest.Mock;
    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url === '/api/admin/sub-events/se-rehearsal' && options?.method === 'DELETE') {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ success: true, data: { id: 'se-rehearsal' } }),
        });
      }
      return baseFetch(url, options);
    }) as any;

    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    const table = screen.getByRole('table', { name: 'Sub-events access matrix' });

    // Click Delete in header -> opens confirmation alertdialog
    fireEvent.click(screen.getByRole('button', { name: 'Delete sub-event Rehearsal Dinner' }));
    const confirmDialog = screen.getByRole('alertdialog', { name: 'Delete Sub-Event' });
    expect(confirmDialog).toBeInTheDocument();

    // Cancel keeps column intact
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(within(table).getByText('Rehearsal Dinner')).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalledWith('/api/admin/sub-events/se-rehearsal', expect.anything());

    // Open again and confirm deletion
    fireEvent.click(screen.getByRole('button', { name: 'Delete sub-event Rehearsal Dinner' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Sub-Event' }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/sub-events/se-rehearsal',
        expect.objectContaining({ method: 'DELETE' })
      );
      expect(mockAddToast).toHaveBeenCalledWith('Sub-event deleted successfully.', 'success');
      expect(within(table).queryByText('Rehearsal Dinner')).not.toBeInTheDocument();
    });
  });

  test('Create Sub-Event modal renders via Dialog with accessible title, traps Tab focus, passes jest-axe, and dismisses via Escape and backdrop click', async () => {
    const { container } = render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    const createBtn = screen.getByRole('button', { name: /\+ Create New Sub-Event/i });
    createBtn.focus();
    fireEvent.click(createBtn);

    const dialog = screen.getByRole('dialog', { name: 'Create New Sub-Event' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(within(dialog).getByRole('heading', { level: 2 })).toHaveAttribute('id', labelledBy);

    const titleInput = within(dialog).getByLabelText('Title *');
    const submitBtn = within(dialog).getByRole('button', { name: 'Create Sub-Event' });
    expect(titleInput).toHaveFocus();

    submitBtn.focus();
    fireEvent.keyDown(submitBtn, { key: 'Tab' });
    expect(titleInput).toHaveFocus();
    fireEvent.keyDown(titleInput, { key: 'Tab', shiftKey: true });
    expect(submitBtn).toHaveFocus();

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();

    // Escape closes modal and restores focus to trigger button
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Create New Sub-Event' })).not.toBeInTheDocument();
    });
    expect(createBtn).toHaveFocus();

    // Backdrop click closes modal without creating a sub-event
    fireEvent.click(createBtn);
    const reopened = screen.getByRole('dialog', { name: 'Create New Sub-Event' });
    fireEvent.click(reopened.parentElement?.parentElement as HTMLElement);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Create New Sub-Event' })).not.toBeInTheDocument();
    });
    expect(global.fetch).not.toHaveBeenCalledWith('/api/admin/sub-events', expect.anything());
  });

  test('exposes accessible scrollable region with tabIndex=0 even when table fits within viewport', async () => {
    const { container } = render(<SubEventsMatrixPage />);

    const region = await screen.findByRole('region', { name: 'Sub-events access matrix' });
    expect(region).toBeInTheDocument();
    expect(region).toHaveAttribute('tabindex', '0');

    Object.defineProperty(region, 'scrollWidth', {
      get: () => 800,
      configurable: true,
    });
    Object.defineProperty(region, 'clientWidth', {
      get: () => 800,
      configurable: true,
    });

    expect(screen.getByRole('region', { name: 'Sub-events access matrix' })).toHaveAttribute('tabindex', '0');

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  test('scrolls table container with keyboard keys when focused without interfering with nested checkboxes', async () => {
    render(<SubEventsMatrixPage />);

    const region = await screen.findByRole('region', { name: 'Sub-events access matrix' });
    const aliceAccessCheckbox = screen.getByLabelText('Toggle access for Rehearsal Dinner on Alice Smith');
    const bobAccessCheckbox = screen.getByLabelText('Toggle access for Rehearsal Dinner on Bob Jones');
    const selectAllCheckbox = screen.getByLabelText('Select all page guests');

    expect(aliceAccessCheckbox).toBeChecked();
    expect(bobAccessCheckbox).not.toBeChecked();
    expect(selectAllCheckbox).not.toBeChecked();

    let scrollLeft = 40;
    let scrollTop = 20;

    Object.defineProperty(region, 'scrollLeft', {
      get: () => scrollLeft,
      set: (val: number) => {
        scrollLeft = val;
      },
      configurable: true,
    });

    Object.defineProperty(region, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = val;
      },
      configurable: true,
    });

    Object.defineProperty(region, 'scrollWidth', {
      get: () => 640,
      configurable: true,
    });

    Object.defineProperty(region, 'scrollHeight', {
      get: () => 480,
      configurable: true,
    });

    region.focus();
    expect(region).toHaveFocus();

    fireEvent.keyDown(region, { key: 'ArrowRight' });
    expect(scrollLeft).toBe(80);

    fireEvent.keyDown(region, { key: 'ArrowLeft' });
    expect(scrollLeft).toBe(40);

    fireEvent.keyDown(region, { key: 'End' });
    expect(scrollLeft).toBe(640);

    fireEvent.keyDown(region, { key: 'Home' });
    expect(scrollLeft).toBe(0);

    fireEvent.keyDown(region, { key: 'ArrowDown' });
    expect(scrollTop).toBe(60);

    fireEvent.keyDown(region, { key: 'ArrowUp' });
    expect(scrollTop).toBe(20);

    // Ensure arrow/home/end scrolling did not mutate nested checkbox states or trigger access updates
    expect(aliceAccessCheckbox).toBeChecked();
    expect(bobAccessCheckbox).not.toBeChecked();
    expect(selectAllCheckbox).not.toBeChecked();
    expect(global.fetch).not.toHaveBeenCalledWith(
      '/api/admin/sub-events/access/batch',
      expect.objectContaining({ method: 'POST' })
    );

    // Nested checkboxes remain operable independently
    fireEvent.click(bobAccessCheckbox);
    expect(bobAccessCheckbox).toBeChecked();
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/admin/sub-events/access/batch',
      expect.objectContaining({ method: 'POST' })
    );
  });

  test('renders live Attending, Declined, Pending, and meal option badges per event column header from rsvp-summary', async () => {
    const baseFetch = global.fetch;
    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url === '/api/admin/sub-events/rsvp-summary') {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                global: {
                  totalInvitations: 2,
                  attendingHouseholds: 1,
                  declinedHouseholds: 1,
                  pendingHouseholds: 0,
                  attendingHeadcount: 3,
                  attendingPlusOnes: 2,
                  declinedHeadcount: 1,
                  pendingHeadcount: 0,
                  dietary: {
                    totalWithRestrictions: 0,
                    glutenFree: 0,
                    vegetarian: 0,
                    vegan: 0,
                    dairyFree: 0,
                    nutFree: 0,
                    halal: 0,
                    kosher: 0,
                    other: 0,
                    kids: 0,
                  },
                  mealTotals: [
                    {
                      optionId: 'm-beef',
                      label: 'Short Rib',
                      count: 2,
                      subEventId: 'se-rehearsal',
                      subEventTitle: 'Rehearsal Dinner',
                      dietaryTags: [],
                    },
                  ],
                  questionBreakdowns: [],
                },
                subEvents: [
                  {
                    subEventId: 'se-rehearsal',
                    title: 'Rehearsal Dinner',
                    isPrivate: true,
                    invitedCount: 1,
                    attendingCount: 1,
                    attendingHeadcount: 2,
                    attendingPlusOnes: 1,
                    declinedCount: 0,
                    pendingCount: 0,
                    kidsCount: 0,
                    mealCounts: [
                      { optionId: 'm-beef', label: 'Short Rib', dietaryTags: [], count: 2 },
                    ],
                    dietaryCounts: {},
                    questionBreakdowns: [],
                  },
                  {
                    subEventId: 'se-ceremony',
                    title: 'Main Ceremony',
                    isPrivate: false,
                    invitedCount: 2,
                    attendingCount: 1,
                    attendingHeadcount: 3,
                    attendingPlusOnes: 2,
                    declinedCount: 1,
                    pendingCount: 0,
                    kidsCount: 0,
                    mealCounts: [],
                    dietaryCounts: {},
                    questionBreakdowns: [],
                  },
                ],
              },
            }),
        });
      }
      return (baseFetch as any)(url, options);
    }) as any;

    const { container } = render(<SubEventsMatrixPage />);

    const rehearsalBadges = await screen.findByTestId('sub-event-rsvp-badges-se-rehearsal');
    expect(rehearsalBadges).toHaveTextContent('Attending: 2');
    expect(rehearsalBadges).toHaveTextContent('Declined: 0');
    expect(rehearsalBadges).toHaveTextContent('Pending: 0');
    expect(rehearsalBadges).toHaveTextContent('Short Rib: 2');

    const ceremonyBadges = screen.getByTestId('sub-event-rsvp-badges-se-ceremony');
    expect(ceremonyBadges).toHaveTextContent('Attending: 3');
    expect(ceremonyBadges).toHaveTextContent('Declined: 1');
    expect(ceremonyBadges).toHaveTextContent('Pending: 0');

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();
  });

  test('keeps Edit and Delete column headers mounted when 0 invitation codes match and passes existingSubEvents to modal', async () => {
    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/sub-events/access')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                subEvents: mockMatrixData.subEvents,
                invitationCodes: [],
                pagination: { total: 0, page: 1, limit: 25, totalPages: 1 },
                filterOptions: { partyTags: [], partyGroups: [], householdNames: [] },
              },
            }),
        });
      }
      return Promise.resolve({ ok: false });
    }) as any;

    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(
        screen.getByText('No invitation codes match your filter criteria.')
      ).toBeInTheDocument();
    });

    // Sub-event column headers with Edit and Delete controls remain mounted even with 0 guest rows
    expect(
      screen.getByRole('button', { name: 'Edit sub-event Rehearsal Dinner' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Delete sub-event Rehearsal Dinner' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Edit sub-event Main Ceremony' })
    ).toBeInTheDocument();

    // Opening "+ Create New Sub-Event" renders Existing Sub-Events switcher inside modal
    fireEvent.click(screen.getByRole('button', { name: /\+ Create New Sub-Event/i }));
    const dialog = screen.getByRole('dialog', { name: 'Create New Sub-Event' });
    expect(within(dialog).getByText(/Existing Sub-Events/i)).toBeInTheDocument();
  });

  test('renders per-guest eventRsvps status, companions, meals, answers, and dietary notes inside matrix cells', async () => {
    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (url.startsWith('/api/admin/sub-events/access')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                subEvents: mockMatrixData.subEvents,
                invitationCodes: [
                  {
                    ...mockMatrixData.invitationCodes[0],
                    eventRsvps: {
                      'se-rehearsal': {
                        status: 'attending',
                        plusOneCount: 1,
                        plusOneNames: ['Jordan Smith'],
                        dietaryNotes: 'No peanuts',
                        meals: [
                          {
                            attendee: 'Alice Smith',
                            optionId: 'm-salmon',
                            label: 'Herb Salmon',
                            dietaryTags: ['gluten-free'],
                          },
                          {
                            attendee: 'Jordan Smith',
                            optionId: 'm-kids',
                            label: 'Kids Pasta',
                            dietaryTags: ['kids'],
                          },
                        ],
                        answers: [{ prompt: 'Need shuttle?', answer: 'Yes' }],
                      },
                    },
                  },
                ],
                pagination: { total: 1, page: 1, limit: 25, totalPages: 1 },
                filterOptions: { partyTags: [], partyGroups: [], householdNames: [] },
              },
            }),
        });
      }
      return Promise.resolve({ ok: false });
    }) as any;

    render(<SubEventsMatrixPage />);

    const cellRsvp = await screen.findByTestId('matrix-cell-rsvp-inv-1-se-rehearsal');
    expect(cellRsvp).toHaveTextContent('Attending (+1)');
    expect(cellRsvp).toHaveTextContent('+1: Jordan Smith');
    expect(cellRsvp).toHaveTextContent('Alice Smith: Herb Salmon (gluten-free)');
    expect(cellRsvp).toHaveTextContent('Jordan Smith: Kids Pasta (kids)');
    expect(cellRsvp).toHaveTextContent('Need shuttle?: Yes');
    expect(cellRsvp).toHaveTextContent('Dietary: No peanuts');
  });

  test('exposes polite role="status" live region while loading sub-event access matrix and passes jest-axe', async () => {
    let resolveFetch: (_value: unknown) => void = () => {};
    (global.fetch as jest.Mock).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    );

    const { container, unmount } = render(<SubEventsMatrixPage />);

    const loadingStatus = screen.getByRole('status');
    expect(loadingStatus).toHaveTextContent('Loading sub-event access matrix...');
    expect(loadingStatus).toHaveAttribute('aria-live', 'polite');
    expect(loadingStatus).toHaveAttribute('aria-atomic', 'true');
    expect(loadingStatus).not.toHaveClass('sr-only');
    expect(await axe(container)).toHaveNoViolations();

    unmount();
    resolveFetch({ ok: false });
  });

  test('does not refetch /api/admin/sub-events/rsvp-summary when paginating, changing page size, searching, or changing filters', async () => {
    const baseFetch = global.fetch;
    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url === '/api/admin/sub-events/rsvp-summary') {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                global: {
                  totalInvitations: 40,
                  attendingHouseholds: 20,
                  declinedHouseholds: 5,
                  pendingHouseholds: 15,
                  attendingHeadcount: 35,
                  attendingPlusOnes: 15,
                  declinedHeadcount: 5,
                  pendingHeadcount: 15,
                  dietary: {
                    totalWithRestrictions: 0,
                    glutenFree: 0,
                    vegetarian: 0,
                    vegan: 0,
                    dairyFree: 0,
                    nutFree: 0,
                    halal: 0,
                    kosher: 0,
                    other: 0,
                    kids: 0,
                  },
                  mealTotals: [],
                  questionBreakdowns: [],
                },
                subEvents: [
                  {
                    subEventId: 'se-rehearsal',
                    title: 'Rehearsal Dinner',
                    isPrivate: true,
                    invitedCount: 20,
                    attendingCount: 10,
                    attendingHeadcount: 15,
                    attendingPlusOnes: 5,
                    declinedCount: 2,
                    pendingCount: 8,
                    kidsCount: 0,
                    mealCounts: [],
                    dietaryCounts: {},
                    questionBreakdowns: [],
                  },
                ],
              },
            }),
        });
      }
      if (
        typeof url === 'string' &&
        url.startsWith('/api/admin/sub-events/access?') &&
        (!options || !options.method || options.method === 'GET')
      ) {
        const parsed = new URL(url, 'http://localhost:3000');
        const page = Number(parsed.searchParams.get('page') || '1');
        const limit = Number(parsed.searchParams.get('limit') || '25');
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                subEvents: mockMatrixData.subEvents,
                invitationCodes: mockMatrixData.invitationCodes,
                pagination: { total: 50, page, limit, totalPages: 2 },
                filterOptions: {
                  partyTags: ['Bridal Party', 'VIP', 'Friends'],
                  partyGroups: ['Bridal Party', 'Friends'],
                  householdNames: ['Smith Family', 'Jones Household'],
                },
              },
            }),
        });
      }
      return (baseFetch as any)(url, options);
    }) as any;

    const countSummaryCalls = () =>
      (global.fetch as jest.Mock).mock.calls.filter(
        ([url]) => url === '/api/admin/sub-events/rsvp-summary'
      ).length;

    const countAccessCalls = () =>
      (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) =>
          typeof url === 'string' &&
          url.startsWith('/api/admin/sub-events/access?') &&
          (!opts || !opts.method || opts.method === 'GET')
      ).length;

    render(<SubEventsMatrixPage />);

    await screen.findByTestId('sub-event-rsvp-badges-se-rehearsal');
    expect(countSummaryCalls()).toBe(1);
    expect(countAccessCalls()).toBe(1);

    // 1. Paginate to Page 2
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(countAccessCalls()).toBe(2);
    });
    expect(countSummaryCalls()).toBe(1);

    // 2. Change page size
    fireEvent.change(screen.getByLabelText('Rows per page'), { target: { value: '50' } });
    await waitFor(() => {
      expect(countAccessCalls()).toBe(3);
    });
    expect(countSummaryCalls()).toBe(1);

    // 3. Filter by Party Tag
    fireEvent.change(screen.getByLabelText('Filter by Party Tag'), {
      target: { value: 'Bridal Party' },
    });
    await waitFor(() => {
      expect(countAccessCalls()).toBe(4);
    });
    expect(countSummaryCalls()).toBe(1);

    // 4. Filter by Party Group
    fireEvent.change(screen.getByLabelText('Filter by Party Group'), {
      target: { value: 'Friends' },
    });
    await waitFor(() => {
      expect(countAccessCalls()).toBe(5);
    });
    expect(countSummaryCalls()).toBe(1);

    // 5. Filter by Household
    fireEvent.change(screen.getByLabelText('Filter by Household'), {
      target: { value: 'Smith Family' },
    });
    await waitFor(() => {
      expect(countAccessCalls()).toBe(6);
    });
    expect(countSummaryCalls()).toBe(1);

    // 6. Search text (wait past 250ms debounce)
    fireEvent.change(screen.getByPlaceholderText(/Search guest, code, household/i), {
      target: { value: 'Alice' },
    });
    await waitFor(
      () => {
        expect(countAccessCalls()).toBe(7);
      },
      { timeout: 2000 }
    );
    expect(countSummaryCalls()).toBe(1);
  });

  test('invalidates and refetches /api/admin/sub-events/rsvp-summary after single-cell, column, row, batch, and sub-event mutations', async () => {
    let summaryCallCount = 0;
    const baseFetch = global.fetch;
    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url === '/api/admin/sub-events/rsvp-summary') {
        summaryCallCount += 1;
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                global: {
                  totalInvitations: 2,
                  attendingHouseholds: 1,
                  declinedHouseholds: 0,
                  pendingHouseholds: 1,
                  attendingHeadcount: summaryCallCount,
                  attendingPlusOnes: 0,
                  declinedHeadcount: 0,
                  pendingHeadcount: 1,
                  dietary: {
                    totalWithRestrictions: 0,
                    glutenFree: 0,
                    vegetarian: 0,
                    vegan: 0,
                    dairyFree: 0,
                    nutFree: 0,
                    halal: 0,
                    kosher: 0,
                    other: 0,
                    kids: 0,
                  },
                  mealTotals: [],
                  questionBreakdowns: [],
                },
                subEvents: [
                  {
                    subEventId: 'se-rehearsal',
                    title: 'Rehearsal Dinner',
                    isPrivate: true,
                    invitedCount: 2,
                    attendingCount: 1,
                    attendingHeadcount: summaryCallCount,
                    attendingPlusOnes: 0,
                    declinedCount: 0,
                    pendingCount: 1,
                    kidsCount: 0,
                    mealCounts: [],
                    dietaryCounts: {},
                    questionBreakdowns: [],
                  },
                ],
              },
            }),
        });
      }
      if (url === '/api/admin/sub-events/se-rehearsal' && options?.method === 'PUT') {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: { id: 'se-rehearsal', title: 'Updated Rehearsal', isPrivate: true },
            }),
        });
      }
      if (url === '/api/admin/sub-events/se-rehearsal' && options?.method === 'DELETE') {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ success: true }),
        });
      }
      return (baseFetch as any)(url, options);
    }) as any;

    render(<SubEventsMatrixPage />);

    await screen.findByTestId('sub-event-rsvp-badges-se-rehearsal');
    expect(summaryCallCount).toBe(1);

    // 1. Single-cell toggle
    fireEvent.click(screen.getByLabelText('Toggle access for Rehearsal Dinner on Bob Jones'));
    await waitFor(() => expect(summaryCallCount).toBe(2));

    // 2. Bulk column toggle
    fireEvent.click(screen.getByTitle(/Grant Rehearsal Dinner access to all 2 matching guests/i));
    await waitFor(() => expect(summaryCallCount).toBe(3));

    // 3. Bulk row toggle (revocation now requires alertdialog confirmation)
    const aliceRow = screen.getByText('Alice Smith').closest('tr')!;
    fireEvent.click(within(aliceRow).getByRole('button', { name: /Revoke All private events for Alice Smith/i }));
    const rowRevokeDialog = screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    fireEvent.click(within(rowRevokeDialog).getByRole('button', { name: 'Confirm Revoke' }));
    await waitFor(() => expect(summaryCallCount).toBe(4));

    // 4. Batch selected-row action
    fireEvent.click(screen.getByLabelText('Select row for Alice Smith'));
    fireEvent.click(screen.getByRole('button', { name: 'Grant Selected Events' }));
    await waitFor(() => expect(summaryCallCount).toBe(5));

    // 5. Create sub-event
    fireEvent.click(screen.getByRole('button', { name: /\+ Create New Sub-Event/i }));
    const createDialog = screen.getByRole('dialog', { name: 'Create New Sub-Event' });
    fireEvent.change(within(createDialog).getByLabelText(/^Title/i), {
      target: { value: 'After Party' },
    });
    fireEvent.click(within(createDialog).getByRole('button', { name: /Create Sub-Event/i }));
    await waitFor(() => expect(summaryCallCount).toBe(6));

    // 6. Edit sub-event
    fireEvent.click(screen.getByRole('button', { name: 'Edit sub-event Rehearsal Dinner' }));
    const editDialog = screen.getByRole('dialog', { name: /Edit Sub-Event/i });
    fireEvent.change(within(editDialog).getByLabelText(/^Title/i), {
      target: { value: 'Updated Rehearsal' },
    });
    fireEvent.click(within(editDialog).getByRole('button', { name: /Save Changes/i }));
    await waitFor(() => expect(summaryCallCount).toBe(7));

    // 7. Delete sub-event
    fireEvent.click(screen.getByRole('button', { name: /Delete sub-event (Updated Rehearsal|Rehearsal Dinner)/i }));
    const deleteDialog = screen.getByRole('alertdialog', { name: /Delete Sub-Event/i });
    fireEvent.click(within(deleteDialog).getByRole('button', { name: /Delete Sub-Event/i }));
    await waitFor(() => expect(summaryCallCount).toBe(8));
  });

  test('pins checkbox and Guest / Code Details columns only at md+ with responsive scroll-padding-left on table region', async () => {
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    const tableRegion = screen.getByRole('region', { name: 'Sub-events access matrix' });
    expect(tableRegion.style.scrollPaddingLeft).toBe('');
    expect(tableRegion.style.getPropertyValue('--table-scroll-padding-left')).toBe('19.5rem');
    expect(tableRegion).toHaveClass('md:[scroll-padding-left:var(--table-scroll-padding-left)]');

    const selectAllTh = screen.getByLabelText('Select all page guests').closest('th')!;
    expect(selectAllTh.className.split(/\s+/)).toContain('md:sticky');
    expect(selectAllTh.className.split(/\s+/)).toContain('md:left-0');
    expect(selectAllTh.className.split(/\s+/)).not.toContain('sticky');

    const guestDetailsTh = screen.getByText('Guest / Code Details').closest('th')!;
    expect(guestDetailsTh.className.split(/\s+/)).toContain('md:sticky');
    expect(guestDetailsTh.className.split(/\s+/)).toContain('md:left-12');
    expect(guestDetailsTh.className.split(/\s+/)).not.toContain('sticky');

    const aliceRow = screen.getByText('Alice Smith').closest('tr')!;
    const aliceCheckboxTd = within(aliceRow).getByLabelText('Select row for Alice Smith').closest('td')!;
    const aliceDetailsTd = screen.getByText('Alice Smith').closest('td')!;
    expect(aliceCheckboxTd.className.split(/\s+/)).toContain('md:sticky');
    expect(aliceCheckboxTd.className.split(/\s+/)).toContain('md:left-0');
    expect(aliceCheckboxTd.className.split(/\s+/)).not.toContain('sticky');
    expect(aliceDetailsTd.className.split(/\s+/)).toContain('md:sticky');
    expect(aliceDetailsTd.className.split(/\s+/)).toContain('md:left-12');
    expect(aliceDetailsTd.className.split(/\s+/)).not.toContain('sticky');
  });

  test('gates column, row, and floating-bar bulk revocations behind role=alertdialog with counts and cancels cleanly', async () => {
    const baseFetch = global.fetch as jest.Mock;
    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url.startsWith('/api/admin/sub-events/access') && (!options || !options.method || options.method === 'GET')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                subEvents: [
                  { id: 'se-rehearsal', title: 'Rehearsal Dinner', isPrivate: true, category: 'Dining' },
                  { id: 'se-brunch', title: 'Farewell Brunch', isPrivate: true, category: 'Dining' },
                ],
                invitationCodes: [
                  {
                    id: 'inv-1',
                    code: 'BRIDAL01',
                    guestName: 'Alice Smith',
                    householdName: 'Smith Family',
                    partyGroup: 'Bridal Party',
                    partyTags: ['Bridal Party'],
                    allowedSubEventIds: ['se-rehearsal', 'se-brunch'],
                    eventRsvps: {
                      'se-rehearsal': { status: 'attending', plusOneCount: 0, plusOneNames: [], meals: [], answers: [] },
                      'se-brunch': { status: 'declined', plusOneCount: 0, plusOneNames: [], meals: [], answers: [] },
                    },
                  },
                  {
                    id: 'inv-2',
                    code: 'GUEST02',
                    guestName: 'Bob Jones',
                    householdName: 'Jones Household',
                    partyGroup: 'Friends',
                    partyTags: ['Friends'],
                    allowedSubEventIds: ['se-rehearsal'],
                    eventRsvps: {
                      'se-rehearsal': { status: 'attending', plusOneCount: 0, plusOneNames: [], meals: [], answers: [] },
                    },
                  },
                ],
                pagination: { total: 2, page: 1, limit: 25, totalPages: 1 },
                filterOptions: { partyTags: ['Bridal Party', 'Friends'], partyGroups: [], householdNames: [] },
              },
            }),
        });
      }
      return baseFetch(url, options);
    }) as any;

    const { container } = render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    const getBatchCalls = () =>
      (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) => url === '/api/admin/sub-events/access/batch' && opts?.method === 'POST'
      );

    // 1. Column bulk revoke: open dialog, verify counts, cancel -> no POST
    fireEvent.click(screen.getByTitle(/Revoke Rehearsal Dinner access from all 2 matching guests/i));
    const colDialog = screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    expect(colDialog).toHaveTextContent(/2 matching guests/i);
    expect(colDialog).toHaveTextContent(/Rehearsal Dinner/i);
    expect(colDialog).toHaveTextContent(/2 guests have submitted RSVPs/i);

    const axeDialogResults = await axe(container);
    expect(axeDialogResults).toHaveNoViolations();

    fireEvent.click(within(colDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog', { name: 'Confirm Bulk Revocation' })).not.toBeInTheDocument();
    });
    expect(getBatchCalls()).toHaveLength(0);

    // 2. Column bulk revoke: confirm -> sends POST
    fireEvent.click(screen.getByTitle(/Revoke Rehearsal Dinner access from all 2 matching guests/i));
    const colDialogConfirm = screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    fireEvent.click(within(colDialogConfirm).getByRole('button', { name: 'Confirm Revoke' }));

    await waitFor(() => {
      expect(getBatchCalls()).toHaveLength(1);
    });
    expect(JSON.parse(getBatchCalls()[0][1].body)).toMatchObject({
      action: 'revoke',
      subEventIds: ['se-rehearsal'],
    });

    // 3. Row bulk revoke: open dialog, cancel -> still 1 POST
    const aliceRow = screen.getByText('Alice Smith').closest('tr')!;
    fireEvent.click(within(aliceRow).getByRole('button', { name: /Revoke All private events for Alice Smith/i }));
    const rowDialog = screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    expect(rowDialog).toHaveTextContent(/1 guest/i);
    expect(rowDialog).toHaveTextContent(/2 private events/i);
    fireEvent.click(within(rowDialog).getByRole('button', { name: 'Cancel' }));
    expect(getBatchCalls()).toHaveLength(1);
  });

  test('floating StickyBar event picker scopes Grant and Revoke Selected Events to chosen private subEventIds and supports Escape focus return', async () => {
    const baseFetch = global.fetch as jest.Mock;
    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url.startsWith('/api/admin/sub-events/access') && (!options || !options.method || options.method === 'GET')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                subEvents: [
                  { id: 'se-rehearsal', title: 'Rehearsal Dinner', isPrivate: true, category: 'Dining' },
                  { id: 'se-brunch', title: 'Farewell Brunch', isPrivate: true, category: 'Dining' },
                  { id: 'se-ceremony', title: 'Main Ceremony', isPrivate: false, category: 'Main' },
                ],
                invitationCodes: [
                  {
                    id: 'inv-1',
                    code: 'BRIDAL01',
                    guestName: 'Alice Smith',
                    householdName: 'Smith Family',
                    partyGroup: 'Bridal Party',
                    partyTags: ['Bridal Party'],
                    allowedSubEventIds: ['se-rehearsal', 'se-brunch'],
                    rsvpCount: 1,
                  },
                  {
                    id: 'inv-2',
                    code: 'GUEST02',
                    guestName: 'Bob Jones',
                    householdName: 'Jones Household',
                    partyGroup: 'Friends',
                    partyTags: ['Friends'],
                    allowedSubEventIds: [],
                    rsvpCount: 0,
                  },
                ],
                pagination: { total: 2, page: 1, limit: 25, totalPages: 1 },
                filterOptions: { partyTags: ['Bridal Party', 'Friends'], partyGroups: [], householdNames: [] },
              },
            }),
        });
      }
      return baseFetch(url, options);
    }) as any;

    const { container } = render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    // Select Alice & Bob
    fireEvent.click(screen.getByLabelText('Select row for Alice Smith'));
    fireEvent.click(screen.getByLabelText('Select row for Bob Jones'));

    const pickerTrigger = screen.getByRole('button', { name: /Target Events \(2 selected\)/i });
    expect(pickerTrigger).toHaveAttribute('aria-expanded', 'false');

    // Open popover
    pickerTrigger.focus();
    fireEvent.click(pickerTrigger);
    expect(pickerTrigger).toHaveAttribute('aria-expanded', 'true');
    const pickerGroup = screen.getByRole('group', { name: 'Select target private events' });

    // Popover controls MUST appear after the trigger in DOM/tab order so Tab from trigger enters the picker
    expect(
      Boolean(pickerTrigger.compareDocumentPosition(pickerGroup) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);

    // Escape while focus remains on the trigger closes the picker and keeps focus on the trigger
    fireEvent.keyDown(pickerTrigger, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Select target private events' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(pickerTrigger);

    // Reopen and toggle an event checkbox
    fireEvent.click(pickerTrigger);
    const reopenedPickerGroup = screen.getByRole('group', { name: 'Select target private events' });

    const axePopoverResults = await axe(container);
    expect(axePopoverResults).toHaveNoViolations();

    // Uncheck Farewell Brunch so only Rehearsal Dinner remains selected
    const brunchCheckbox = within(reopenedPickerGroup).getByRole('checkbox', { name: 'Farewell Brunch' });
    brunchCheckbox.focus();
    fireEvent.click(brunchCheckbox);
    expect(screen.getByRole('button', { name: /Target Events \(1 selected\)/i })).toBeInTheDocument();

    // Close with Escape from inside the picker and verify focus returns to trigger
    fireEvent.keyDown(brunchCheckbox, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Select target private events' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(pickerTrigger);

    // Grant Selected Events -> sends only ['se-rehearsal']
    fireEvent.click(screen.getByRole('button', { name: 'Grant Selected Events' }));
    await waitFor(() => {
      const batchCalls = (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) => url === '/api/admin/sub-events/access/batch' && opts?.method === 'POST'
      );
      expect(batchCalls).toHaveLength(1);
      expect(JSON.parse(batchCalls[0][1].body)).toEqual({
        action: 'grant',
        invitationCodeIds: ['inv-1', 'inv-2'],
        subEventIds: ['se-rehearsal'],
      });
    });

    // Uncheck Bob so only Alice remains selected, then revoke selected event -> opens alertdialog -> confirms -> sends only ['se-rehearsal']
    fireEvent.click(screen.getByLabelText('Select row for Bob Jones'));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Selected Events' }));
    const revokeDialog = screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    expect(within(revokeDialog).getByText(/Rehearsal Dinner/i)).toBeInTheDocument();
    fireEvent.click(within(revokeDialog).getByRole('button', { name: 'Confirm Revoke' }));

    await waitFor(() => {
      const batchCalls = (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) => url === '/api/admin/sub-events/access/batch' && opts?.method === 'POST'
      );
      expect(batchCalls).toHaveLength(2);
      expect(JSON.parse(batchCalls[1][1].body)).toEqual({
        action: 'revoke',
        invitationCodeIds: ['inv-1'],
        subEventIds: ['se-rehearsal'],
      });
    });
  });

  test('column revocation dialog shows filtered multi-page submitted RSVP count across later pages and reports unavailable when absent', async () => {
    const baseFetch = global.fetch as jest.Mock;
    let includeSubmittedCounts = true;

    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url.startsWith('/api/admin/sub-events/rsvp-summary')) {
        // Global unfiltered summary has 99 responses, which must NOT be shown for a filtered scope
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                subEvents: [
                  {
                    subEventId: 'se-rehearsal',
                    title: 'Rehearsal Dinner',
                    attendingCount: 90,
                    declinedCount: 9,
                    pendingCount: 0,
                    mealCounts: [],
                  },
                ],
              },
            }),
        });
      }
      if (url.startsWith('/api/admin/sub-events/access') && (!options || !options.method || options.method === 'GET')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                subEvents: [
                  { id: 'se-rehearsal', title: 'Rehearsal Dinner', isPrivate: true, category: 'Dining' },
                ],
                // Page 1 has NO submitted RSVPs; all 4 submitted RSVPs are on page 2
                invitationCodes: [
                  {
                    id: 'inv-1',
                    code: 'VIP01',
                    guestName: 'Alice Smith',
                    householdName: 'Smith Family',
                    partyGroup: 'Bridal Party',
                    partyTags: ['VIP'],
                    allowedSubEventIds: ['se-rehearsal'],
                    eventRsvps: {},
                  },
                ],
                ...(includeSubmittedCounts
                  ? { submittedRsvpCountsByEvent: { 'se-rehearsal': 4 } }
                  : {}),
                pagination: { total: 30, page: 1, limit: 25, totalPages: 2 },
                filterOptions: { partyTags: ['VIP'], partyGroups: ['Bridal Party'], householdNames: [] },
              },
            }),
        });
      }
      return baseFetch(url, options);
    }) as any;

    const { unmount } = render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    // Apply a filter so column revocation targets a filtered multi-page scope
    fireEvent.change(screen.getByLabelText('Filter by Party Tag'), { target: { value: 'VIP' } });
    await waitFor(() => {
      expect(
        (global.fetch as jest.Mock).mock.calls.some(([url]) =>
          typeof url === 'string' && url.includes('partyTag=VIP')
        )
      ).toBe(true);
    });

    // Case 1: Filtered multi-page scope with submittedRsvpCountsByEvent shows full count (4), not page-1 count (0) and not global count (99)
    fireEvent.click(screen.getByTitle(/Revoke Rehearsal Dinner access from all 30 matching guests/i));
    const dialogWithCount = screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    expect(dialogWithCount).toHaveTextContent(/30 matching guests/i);
    expect(dialogWithCount).toHaveTextContent(/4 guests have submitted RSVPs for this event/i);
    expect(dialogWithCount).not.toHaveTextContent(/99/);
    fireEvent.click(within(dialogWithCount).getByRole('button', { name: 'Cancel' }));
    unmount();

    // Case 2: When submittedRsvpCountsByEvent is unavailable on a multi-page filtered result, explicitly report unavailability instead of omitting warning
    includeSubmittedCounts = false;
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Filter by Party Tag'), { target: { value: 'VIP' } });
    await waitFor(() => {
      const calls = (global.fetch as jest.Mock).mock.calls.filter(
        ([url]) => typeof url === 'string' && url.includes('partyTag=VIP')
      );
      expect(calls.length).toBeGreaterThanOrEqual(2);
    });

    fireEvent.click(screen.getByTitle(/Revoke Rehearsal Dinner access from all 30 matching guests/i));
    const dialogUnavailable = screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    expect(dialogUnavailable).toHaveTextContent(/30 matching guests/i);
    expect(dialogUnavailable).toHaveTextContent(
      /Submitted RSVP count across all matching guests is currently unavailable/i
    );
  });

  test('cross-page selected-row revocation calls dryRun preview for exact RSVP count and warns when preview fails', async () => {
    let previewShouldFail = false;

    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url.startsWith('/api/admin/sub-events/access') && (!options || !options.method || options.method === 'GET')) {
        const parsed = new URL(url, 'http://localhost:3000');
        const page = Number(parsed.searchParams.get('page') || '1');
        const pageCodes =
          page === 1
            ? [
              {
                id: 'inv-p1',
                code: 'PAGE01',
                guestName: 'Alice PageOne',
                allowedSubEventIds: ['se-rehearsal'],
                eventRsvps: {
                  'se-rehearsal': { status: 'attending', plusOneCount: 0, plusOneNames: [], meals: [], answers: [] },
                },
              },
            ]
            : [
              {
                id: 'inv-p2',
                code: 'PAGE02',
                guestName: 'Bob PageTwo',
                allowedSubEventIds: ['se-rehearsal'],
                eventRsvps: {
                  'se-rehearsal': { status: 'declined', plusOneCount: 0, plusOneNames: [], meals: [], answers: [] },
                },
              },
            ];

        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                subEvents: [
                  { id: 'se-rehearsal', title: 'Rehearsal Dinner', isPrivate: true, category: 'Dining' },
                ],
                invitationCodes: pageCodes,
                pagination: { total: 2, page, limit: 1, totalPages: 2 },
                filterOptions: { partyTags: [], partyGroups: [], householdNames: [] },
              },
            }),
        });
      }
      if (url === '/api/admin/sub-events/access/batch' && options?.method === 'POST') {
        const parsedBody = JSON.parse(options.body);
        if (parsedBody.dryRun) {
          if (previewShouldFail) {
            return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: 'Server error' }) });
          }
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  success: true,
                  dryRun: true,
                  count: 0,
                  updatedCount: 0,
                  targetCodeCount: parsedBody.invitationCodeIds.length,
                  submittedRsvpCount: 2,
                  subEventIds: parsedBody.subEventIds,
                  action: parsedBody.action,
                },
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ success: true, data: { count: 2 } }),
        });
      }
      return Promise.resolve({ ok: false });
    }) as any;

    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice PageOne')).toBeInTheDocument();
    });

    // Select guest on Page 1, navigate to Page 2, select guest on Page 2
    fireEvent.click(screen.getByLabelText('Select row for Alice PageOne'));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(screen.getByText('Bob PageTwo')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByLabelText('Select row for Bob PageTwo'));

    // Click Revoke Selected Events -> sends dryRun preview and shows authoritative count (2)
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Selected Events' }));

    const dialog = await screen.findByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    expect(dialog).toHaveTextContent(/2 selected guests/i);
    expect(dialog).toHaveTextContent(/2 guests have submitted RSVPs for this event/i);

    const dryRunCalls = (global.fetch as jest.Mock).mock.calls.filter(
      ([url, opts]) =>
        url === '/api/admin/sub-events/access/batch' &&
        opts?.method === 'POST' &&
        JSON.parse(opts.body).dryRun === true
    );
    expect(dryRunCalls).toHaveLength(1);
    expect(JSON.parse(dryRunCalls[0][1].body)).toEqual({
      invitationCodeIds: ['inv-p1', 'inv-p2'],
      subEventIds: ['se-rehearsal'],
      action: 'revoke',
      dryRun: true,
    });

    // Cancel and simulate preview failure -> must warn that RSVP count is unavailable instead of showing 0
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    previewShouldFail = true;
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Selected Events' }));

    const fallbackDialog = await screen.findByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    expect(fallbackDialog).toHaveTextContent(
      /Submitted RSVP count across selected guests is currently unavailable/i
    );
    expect(fallbackDialog).not.toHaveTextContent(/0 guests have submitted RSVPs/i);
  });

  test('concurrent single-cell toggles send atomic batch calls and targeted rollback preserves other concurrent edits', async () => {
    const deferredResolvers: Array<(value: any) => void> = [];
    const baseFetch = global.fetch as jest.Mock;

    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (url.startsWith('/api/admin/sub-events/access') && (!options || !options.method || options.method === 'GET')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                subEvents: [
                  { id: 'se-rehearsal', title: 'Rehearsal Dinner', isPrivate: true, category: 'Dining' },
                  { id: 'se-brunch', title: 'Farewell Brunch', isPrivate: true, category: 'Dining' },
                ],
                invitationCodes: [
                  {
                    id: 'inv-1',
                    code: 'BRIDAL01',
                    guestName: 'Alice Smith',
                    allowedSubEventIds: [],
                  },
                ],
                pagination: { total: 1, page: 1, limit: 25, totalPages: 1 },
                filterOptions: { partyTags: [], partyGroups: [], householdNames: [] },
              },
            }),
        });
      }
      if (url === '/api/admin/sub-events/access/batch' && options?.method === 'POST') {
        return new Promise((resolve) => {
          deferredResolvers.push(resolve);
        });
      }
      return baseFetch(url, options);
    }) as any;

    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    const rehearsalCb = screen.getByLabelText('Toggle access for Rehearsal Dinner on Alice Smith');
    const brunchCb = screen.getByLabelText('Toggle access for Farewell Brunch on Alice Smith');
    expect(rehearsalCb).not.toBeChecked();
    expect(brunchCb).not.toBeChecked();

    // Trigger two concurrent toggles for the same guest
    fireEvent.click(rehearsalCb);
    fireEvent.click(brunchCb);

    expect(rehearsalCb).toBeChecked();
    expect(brunchCb).toBeChecked();
    expect(deferredResolvers).toHaveLength(2);

    const postCalls = (global.fetch as jest.Mock).mock.calls.filter(
      ([url, opts]) => url === '/api/admin/sub-events/access/batch' && opts?.method === 'POST'
    );
    expect(JSON.parse(postCalls[0][1].body)).toEqual({
      invitationCodeIds: ['inv-1'],
      subEventIds: ['se-rehearsal'],
      action: 'grant',
    });
    expect(JSON.parse(postCalls[1][1].body)).toEqual({
      invitationCodeIds: ['inv-1'],
      subEventIds: ['se-brunch'],
      action: 'grant',
    });

    // First toggle fails -> reverts ONLY Rehearsal Dinner while preserving Farewell Brunch
    await act(async () => {
      deferredResolvers[0]({
        ok: false,
        json: () => Promise.resolve({ error: 'Network hiccup' }),
      });
    });

    await waitFor(() => {
      expect(rehearsalCb).not.toBeChecked();
      expect(brunchCb).toBeChecked();
    });

    // Second toggle succeeds -> Farewell Brunch stays checked
    await act(async () => {
      deferredResolvers[1]({
        ok: true,
        json: () => Promise.resolve({ success: true, data: { count: 1 } }),
      });
    });

    await waitFor(() => {
      expect(rehearsalCb).not.toBeChecked();
      expect(brunchCb).toBeChecked();
    });
  });

  test('renders mobile-only quick-jump event pills and exposes unique accessible names on all column and row bulk buttons', async () => {
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    // Mobile quick-jump strip is hidden at md+ and scrolls target column header into view
    const jumpStrip = screen.getByTestId('mobile-event-jump-strip');
    expect(jumpStrip).toHaveClass('md:hidden');

    const table = screen.getByRole('table', { name: 'Sub-events access matrix' });
    const rehearsalTh = within(table).getByText('Rehearsal Dinner').closest('th')!;
    const scrollIntoViewMock = jest.fn();
    rehearsalTh.scrollIntoView = scrollIntoViewMock;

    const jumpPill = within(jumpStrip).getByRole('button', { name: 'Rehearsal Dinner' });
    expect(jumpPill).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(jumpPill);
    expect(jumpPill).toHaveAttribute('aria-pressed', 'true');
    expect(scrollIntoViewMock).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'start',
    });

    // Column bulk buttons expose unique aria-labels containing the event title
    expect(
      screen.getByRole('button', { name: 'Grant All for Rehearsal Dinner' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Revoke All for Rehearsal Dinner' })
    ).toBeInTheDocument();

    // Row bulk buttons expose unique aria-labels containing each guest's name
    expect(
      screen.getByRole('button', { name: 'Grant All private events for Alice Smith' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Revoke All private events for Alice Smith' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Grant All private events for Bob Jones' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Revoke All private events for Bob Jones' })
    ).toBeInTheDocument();
  });

  test('memoizes formatSubEventSchedule across typing, row selection, and single-cell toggles', async () => {
    jest.useFakeTimers();
    const scheduleMock = formatSubEventSchedule as jest.Mock;
    scheduleMock.mockClear();
    try {
      const scheduledSubEvents = [
        {
          id: 'se-rehearsal',
          title: 'Rehearsal Dinner',
          isPrivate: true,
          category: 'Dining',
          startTime: '2026-09-18T18:00:00.000Z',
          endTime: '2026-09-18T21:00:00.000Z',
        },
        {
          id: 'se-ceremony',
          title: 'Main Ceremony',
          isPrivate: false,
          category: 'Main',
          startTime: '2026-09-19T15:00:00.000Z',
          endTime: '2026-09-19T17:00:00.000Z',
        },
      ];

      const baseFetch = global.fetch as jest.Mock;
      global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
        if (
          url.startsWith('/api/admin/sub-events/access') &&
          (!options || !options.method || options.method === 'GET')
        ) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  subEvents: scheduledSubEvents,
                  invitationCodes: mockMatrixData.invitationCodes,
                  pagination: { total: 2, page: 1, limit: 25, totalPages: 1 },
                  filterOptions: { partyTags: [], partyGroups: [], householdNames: [] },
                },
              }),
          });
        }
        return baseFetch(url, options);
      }) as any;

      render(<SubEventsMatrixPage />);

      await waitFor(() => {
        expect(screen.getByText('Alice Smith')).toBeInTheDocument();
      });

      expect(scheduleMock).toHaveBeenCalledTimes(scheduledSubEvents.length);
      scheduleMock.mockClear();

      // 1. Typing in search input (before 250ms debounce fires)
      const searchInput = screen.getByPlaceholderText(/Search guest, code, household/i);
      fireEvent.change(searchInput, { target: { value: 'A' } });
      fireEvent.change(searchInput, { target: { value: 'Al' } });
      fireEvent.change(searchInput, { target: { value: 'Ali' } });
      expect(scheduleMock).toHaveBeenCalledTimes(0);

      // 2. Selecting and deselecting a row
      const aliceRowCheckbox = screen.getByLabelText('Select row for Alice Smith');
      fireEvent.click(aliceRowCheckbox);
      fireEvent.click(aliceRowCheckbox);
      expect(scheduleMock).toHaveBeenCalledTimes(0);

      // 3. Toggling a single private cell
      const bobAccessCheckbox = screen.getByLabelText(
        'Toggle access for Rehearsal Dinner on Bob Jones'
      );
      fireEvent.click(bobAccessCheckbox);
      await waitFor(() => {
        expect(mockAddToast).toHaveBeenCalledWith('Sub-event access updated.', 'success');
      });
      expect(scheduleMock).toHaveBeenCalledTimes(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test('isolates header, row, and cell re-renders with React.Profiler on a 100-row matrix', async () => {
    jest.useFakeTimers();
    try {
      const subEvents = [
        { id: 'se-rehearsal', title: 'Rehearsal Dinner', isPrivate: true, category: 'Dining' },
        { id: 'se-brunch', title: 'Farewell Brunch', isPrivate: true, category: 'Dining' },
        { id: 'se-ceremony', title: 'Main Ceremony', isPrivate: false, category: 'Main' },
      ];
      const invitationCodes = Array.from({ length: 100 }, (_, i) => ({
        id: `inv-${i}`,
        code: `GUEST${String(i).padStart(3, '0')}`,
        guestName: `Guest ${i}`,
        householdName: `Household ${i % 10}`,
        partyGroup: i % 2 === 0 ? 'Family' : 'Friends',
        partyTags: ['VIP'],
        allowedSubEventIds: i % 2 === 0 ? ['se-rehearsal'] : [],
        eventRsvps: {
          'se-rehearsal': {
            status: 'attending' as const,
            plusOneCount: 1,
            plusOneNames: [`Partner ${i}`],
            meals: [
              {
                attendee: `Guest ${i}`,
                label: 'Salmon',
                dietaryTags: ['GF'],
              },
            ],
            answers: [{ prompt: 'Song', answer: 'Dancing Queen' }],
            dietaryNotes: 'No shellfish',
          },
        },
      }));

      const baseFetch = global.fetch as jest.Mock;
      global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
        if (
          url.startsWith('/api/admin/sub-events/access') &&
          (!options || !options.method || options.method === 'GET')
        ) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  subEvents,
                  invitationCodes,
                  pagination: { total: 100, page: 1, limit: 100, totalPages: 1 },
                  filterOptions: {
                    partyTags: ['VIP'],
                    partyGroups: ['Family', 'Friends'],
                    householdNames: [],
                  },
                },
              }),
          });
        }
        return baseFetch(url, options);
      }) as any;

      const renderedIds: string[] = [];
      const handleProfilerRender: ProfilerOnRenderCallback = (id) => {
        renderedIds.push(id);
      };

      render(<SubEventsMatrixClient onProfilerRender={handleProfilerRender} />);

      await waitFor(() => {
        expect(screen.getByText('Guest 0')).toBeInTheDocument();
        expect(screen.getByText('Guest 99')).toBeInTheDocument();
      });

      // Confirm initial mount profiled header, all 100 rows, and all 300 cells
      expect(renderedIds.filter((id) => id === 'matrix-header').length).toBeGreaterThanOrEqual(1);
      expect(renderedIds.filter((id) => id.startsWith('matrix-row-')).length).toBeGreaterThanOrEqual(
        100
      );
      expect(renderedIds.filter((id) => id.startsWith('matrix-cell-')).length).toBeGreaterThanOrEqual(
        300
      );

      // 1. Typing in search input (no rows selected, debounce pending) -> 0 header, 0 row, 0 cell renders
      renderedIds.length = 0;
      const searchInput = screen.getByPlaceholderText(/Search guest, code, household/i);
      fireEvent.change(searchInput, { target: { value: 'G' } });
      fireEvent.change(searchInput, { target: { value: 'Gu' } });
      fireEvent.change(searchInput, { target: { value: 'Gue' } });

      expect(renderedIds).toEqual([]);

      // 2. Selecting a single row -> 0 header renders, only that 1 row renders, 0 cell renders
      renderedIds.length = 0;
      fireEvent.click(screen.getByLabelText('Select row for Guest 0'));

      expect(renderedIds.filter((id) => id === 'matrix-header')).toEqual([]);
      expect(renderedIds.filter((id) => id.startsWith('matrix-row-'))).toEqual(['matrix-row-inv-0']);
      expect(renderedIds.filter((id) => id.startsWith('matrix-cell-'))).toEqual([]);

      // 3. Toggling a single cell -> 0 header renders, only that 1 row and 1 cell render
      renderedIds.length = 0;
      fireEvent.click(screen.getByLabelText('Toggle access for Rehearsal Dinner on Guest 0'));

      await waitFor(() => {
        expect(mockAddToast).toHaveBeenCalledWith('Sub-event access updated.', 'success');
      });

      expect(renderedIds.filter((id) => id === 'matrix-header')).toEqual([]);
      expect(renderedIds.filter((id) => id.startsWith('matrix-row-'))).toEqual(['matrix-row-inv-0']);
      expect(renderedIds.filter((id) => id.startsWith('matrix-cell-'))).toEqual([
        'matrix-cell-inv-0-se-rehearsal',
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('keeps table mounted with aria-busy, inline status bar, and preserved focus during subsequent refetches', async () => {
    let resolveRefetch: ((value: unknown) => void) | null = null;
    let accessGetCount = 0;

    const baseFetch = global.fetch as jest.Mock;
    global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
      if (
        url.startsWith('/api/admin/sub-events/access') &&
        (!options || !options.method || options.method === 'GET')
      ) {
        accessGetCount += 1;
        if (accessGetCount === 2) {
          return new Promise((resolve) => {
            resolveRefetch = resolve;
          });
        }
      }
      return baseFetch(url, options);
    }) as any;

    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    const tableBefore = screen.getByRole('table', { name: 'Sub-events access matrix' });
    const grantAllBtn = screen.getByRole('button', { name: 'Grant All for Rehearsal Dinner' });
    grantAllBtn.focus();
    expect(document.activeElement).toBe(grantAllBtn);

    fireEvent.click(grantAllBtn);

    await waitFor(() => {
      expect(screen.getByText('Updating sub-event access matrix...')).toBeInTheDocument();
    });

    // Table remains mounted (same DOM node) with aria-busy on its container and focus preserved
    const tableDuring = screen.getByRole('table', { name: 'Sub-events access matrix' });
    expect(tableDuring).toBe(tableBefore);
    expect(tableDuring.closest('[aria-busy="true"]')).not.toBeNull();
    expect(document.activeElement).toBe(grantAllBtn);
    expect(screen.queryByText('Loading sub-event access matrix...')).not.toBeInTheDocument();

    // Resolve refetch and verify busy state clears while table & focus remain intact
    await act(async () => {
      resolveRefetch?.({
        ok: true,
        json: () =>
          Promise.resolve({
            success: true,
            data: {
              subEvents: mockMatrixData.subEvents,
              invitationCodes: mockMatrixData.invitationCodes,
              pagination: { total: 2, page: 1, limit: 25, totalPages: 1 },
              filterOptions: {
                partyTags: ['Bridal Party', 'VIP', 'Friends'],
                partyGroups: ['Bridal Party', 'Friends'],
                householdNames: ['Smith Family', 'Jones Household'],
              },
            },
          }),
      });
    });

    await waitFor(() => {
      expect(screen.queryByText('Updating sub-event access matrix...')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('table', { name: 'Sub-events access matrix' })).toBe(tableBefore);
    expect(document.activeElement).toBe(grantAllBtn);
  });

  test('keeps table mounted with empty-row message when filter returns zero rows after initial load', async () => {
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    const tableBefore = screen.getByRole('table', { name: 'Sub-events access matrix' });
    const searchInput = screen.getByPlaceholderText(/Search guest, code, household/i);
    fireEvent.change(searchInput, { target: { value: 'NobodyMatchesThis' } });

    await waitFor(() => {
      expect(
        screen.getByText('No invitation codes match your filter criteria.')
      ).toBeInTheDocument();
    });

    expect(screen.getByRole('table', { name: 'Sub-events access matrix' })).toBe(tableBefore);
  });

  test('restores focus to triggering button when BulkRevokeConfirmDialog closes for column, row, and selected-row revokes', async () => {
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    // 1. Column Revoke All button
    const colRevokeBtn = screen.getByRole('button', { name: 'Revoke All for Rehearsal Dinner' });
    colRevokeBtn.focus();
    fireEvent.click(colRevokeBtn);

    const dialog1 = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog1).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(colRevokeBtn);

    // 2. Row Revoke All button
    const rowRevokeBtn = screen.getByRole('button', {
      name: 'Revoke All private events for Alice Smith',
    });
    rowRevokeBtn.focus();
    fireEvent.click(rowRevokeBtn);

    const dialog2 = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(rowRevokeBtn);

    // 3. Selected-rows Revoke Selected Events button
    fireEvent.click(screen.getByLabelText('Select row for Alice Smith'));
    const revokeSelectedBtn = screen.getByRole('button', { name: 'Revoke Selected Events' });
    revokeSelectedBtn.focus();
    fireEvent.click(revokeSelectedBtn);

    const dialog3 = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog3).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(revokeSelectedBtn);
  });

  test('hands off focus to #matrix-search on Clear Filters and to select-all checkbox on Clear Selection', async () => {
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    // Clear Filters -> focus moves to #matrix-search
    fireEvent.change(screen.getByLabelText('Filter by Party Tag'), {
      target: { value: 'Bridal Party' },
    });
    const clearFiltersBtn = screen.getByRole('button', { name: 'Clear Filters' });
    clearFiltersBtn.focus();
    expect(document.activeElement).toBe(clearFiltersBtn);

    fireEvent.click(clearFiltersBtn);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Clear Filters' })).not.toBeInTheDocument();
      expect(screen.queryByText('Updating sub-event access matrix...')).not.toBeInTheDocument();
    });
    const searchInput = screen.getByPlaceholderText(/Search guest, code, household/i);
    expect(document.activeElement).toBe(searchInput);

    // Clear Selection -> focus moves to header select-all checkbox
    fireEvent.click(screen.getByLabelText('Select row for Alice Smith'));
    const clearSelectionBtn = screen.getByRole('button', { name: 'Clear Selection' });
    clearSelectionBtn.focus();
    expect(document.activeElement).toBe(clearSelectionBtn);

    fireEvent.click(clearSelectionBtn);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Clear Selection' })).not.toBeInTheDocument();
    });
    const selectAllCheckbox = screen.getByLabelText('Select all page guests');
    expect(document.activeElement).toBe(selectAllCheckbox);
  });

  test('preserves selectedRowIds when changing Rows per page', async () => {
    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('Select row for Alice Smith'));
    expect(screen.getByText('1 Guests Selected')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Rows per page'), {
      target: { value: '50' },
    });

    await waitFor(() => {
      const accessGets = (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) =>
          typeof url === 'string' &&
          url.startsWith('/api/admin/sub-events/access?') &&
          (!opts || !opts.method || opts.method === 'GET')
      );
      expect(accessGets[accessGets.length - 1][0]).toContain('limit=50');
      expect(screen.queryByText('Updating sub-event access matrix...')).not.toBeInTheDocument();
    });

    // Selection persists across page size change
    expect(screen.getByText('1 Guests Selected')).toBeInTheDocument();
    expect(screen.getByLabelText('Select row for Alice Smith')).toBeChecked();
  });

  test('requests full metadata on mount and mutations, and omits metadata on page/search/filter changes while retaining cached state', async () => {
    const baseFetch = global.fetch;
    global.fetch = jest.fn().mockImplementation((url: string, options?: RequestInit) => {
      if (
        typeof url === 'string' &&
        url.startsWith('/api/admin/sub-events/access?') &&
        (!options || !options.method || options.method === 'GET')
      ) {
        const parsed = new URL(url, 'http://localhost:3000');
        const page = Number(parsed.searchParams.get('page') || '1');
        const includeFilterOptions = parsed.searchParams.get('includeFilterOptions') !== 'false';
        const includeSubEventMetadata = parsed.searchParams.get('includeSubEventMetadata') !== 'false';
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                ...(includeSubEventMetadata ? { subEvents: mockMatrixData.subEvents } : {}),
                invitationCodes:
                  page === 2
                    ? [
                      {
                        id: 'inv-3',
                        code: 'PAGE203',
                        guestName: 'Carol PageTwo',
                        householdName: 'PageTwo Family',
                        partyGroup: 'Family',
                        partyTags: ['VIP'],
                        allowedSubEventIds: ['se-rehearsal'],
                      },
                    ]
                    : mockMatrixData.invitationCodes,
                pagination: { total: 50, page, limit: 25, totalPages: 2 },
                ...(includeFilterOptions
                  ? {
                    filterOptions: {
                      partyTags: ['Bridal Party', 'VIP', 'Friends'],
                      partyGroups: ['Bridal Party', 'Friends'],
                      householdNames: ['Smith Family', 'Jones Household'],
                    },
                  }
                  : {}),
              },
            }),
        });
      }
      return (baseFetch as typeof fetch)(url, options);
    }) as typeof fetch;

    const getAccessCalls = () =>
      (global.fetch as jest.Mock).mock.calls
        .filter(
          ([url, opts]) =>
            typeof url === 'string' &&
            url.startsWith('/api/admin/sub-events/access?') &&
            (!opts || !opts.method || opts.method === 'GET')
        )
        .map(([url]) => url as string);

    render(<SubEventsMatrixPage />);

    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });

    // Mount call requests full metadata
    expect(getAccessCalls()).toHaveLength(1);
    expect(getAccessCalls()[0]).toContain('includeFilterOptions=true');
    expect(getAccessCalls()[0]).toContain('includeSubEventMetadata=true');

    // Page 2 opts out of filterOptions and subEvents metadata while retaining cached columns and dropdowns
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(screen.getByText('Carol PageTwo')).toBeInTheDocument();
    });
    expect(getAccessCalls()).toHaveLength(2);
    expect(getAccessCalls()[1]).toContain('page=2');
    expect(getAccessCalls()[1]).toContain('includeFilterOptions=false');
    expect(getAccessCalls()[1]).toContain('includeSubEventMetadata=false');
    const matrixTable = screen.getByRole('table', { name: 'Sub-events access matrix' });
    expect(within(matrixTable).getByText('Rehearsal Dinner')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Tag: Bridal Party' })).toBeInTheDocument();

    // Filter change also opts out of repeated metadata
    fireEvent.change(screen.getByLabelText('Filter by Party Tag'), {
      target: { value: 'VIP' },
    });
    await waitFor(() => {
      expect(getAccessCalls()).toHaveLength(3);
    });
    expect(getAccessCalls()[2]).toContain('partyTag=VIP');
    expect(getAccessCalls()[2]).toContain('includeFilterOptions=false');
    expect(getAccessCalls()[2]).toContain('includeSubEventMetadata=false');
  });
});
