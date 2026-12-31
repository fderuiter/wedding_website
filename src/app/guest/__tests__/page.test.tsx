import fs from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import GuestAddressPage from '../GuestPortalClient';
import { ThemeProvider } from '@/components/ThemeProvider';

expect.extend(toHaveNoViolations);

const mockAddToast = jest.fn();
jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({
    addToast: mockAddToast,
  }),
  useOptionalToast: () => ({
    addToast: mockAddToast,
    toasts: [],
  }),
}));

const globalFetch = jest.fn();
global.fetch = globalFetch;

describe('GuestAddressPage (/guest)', () => {
  beforeEach(() => {
    global.fetch = globalFetch;
    globalFetch.mockReset();
    mockAddToast.mockReset();
    window.history.pushState({}, '', '/guest');
  });

  it('renders invitation code entry form when unauthenticated without code param', async () => {
    // Unauthenticated GET /api/guest/address
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: 'Unauthorized' }),
    });

    render(<GuestAddressPage />);

    expect(await screen.findByLabelText('Invitation Code')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Guest RSVP & Address Portal' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Access Guest Portal/i })).toBeInTheDocument();
  });

  it('pre-authenticates session when code query parameter is provided in URL', async () => {
    // Set URL with code query param via pushState
    window.history.pushState({}, '', '/guest?code=AUTOPREAUTH26');

    // 1st fetch: /api/registry/validate-code?code=AUTOPREAUTH26
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        valid: true,
        guestName: 'Marianne Dashwood',
        code: 'AUTOPREAUTH26',
      }),
    });

    // 2nd fetch: /api/guest/address
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Marianne Dashwood',
          code: 'AUTOPREAUTH26',
          addressLine1: 'Barton Cottage',
          addressLine2: '',
          city: 'Devon',
          state: 'England',
          zipCode: 'EX1',
          country: 'UK',
        },
      }),
    });

    render(<GuestAddressPage />);

    await waitFor(() => {
      const hasPostValidateCall = globalFetch.mock.calls.some((call) => {
        const arg = call[0];
        const init = call[1] as RequestInit | undefined;
        const url = typeof arg === 'string' ? arg : arg?.url || '';
        return (
          url.includes('/api/registry/validate-code') &&
          init?.method === 'POST' &&
          String(init?.body || '').includes('AUTOPREAUTH26')
        );
      });
      expect(hasPostValidateCall).toBe(true);
      expect(mockAddToast).toHaveBeenCalledWith('Welcome Marianne Dashwood!', 'success');
    });

    expect(await screen.findByText('Mailing Address')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Barton Cottage')).toBeInTheDocument();
  });

  it('manually validates code form and authenticates guest session', async () => {
    // Initial fetch unauthenticated
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: 'Unauthorized' }),
    });

    render(<GuestAddressPage />);

    const codeInput = await screen.findByLabelText('Invitation Code');
    fireEvent.change(codeInput, { target: { value: 'MANUALCODE26' } });

    // validate-code call
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        valid: true,
        guestName: 'Elinor Dashwood',
        code: 'MANUALCODE26',
      }),
    });

    // subsequent fetchAddress call
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Elinor Dashwood',
          code: 'MANUALCODE26',
          addressLine1: 'Norland Park',
          city: 'Sussex',
          state: '',
          zipCode: '',
          country: 'UK',
        },
      }),
    });

    const submitBtn = screen.getByRole('button', { name: /Access Guest Portal/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith('Welcome Elinor Dashwood!', 'success');
    });

    expect(await screen.findByText('Mailing Address')).toBeInTheDocument();
  });

  it('cancels pending validation when user submits a new code before the previous one completes', async () => {
    const signals: { slow: AbortSignal | null; fast: AbortSignal | null } = {
      slow: null,
      fast: null,
    };

    globalFetch.mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      const signal = (init?.signal || input?.signal) as AbortSignal;
      const rawBody = typeof init?.body === 'string' ? init.body : '';

      if ((url.includes('/api/guest/session') || url.includes('/api/guest/address')) && !signals.fast) {
        // Initial session check: unauthenticated
        return {
          ok: false,
          status: 401,
          json: async () => ({ success: false, error: 'Unauthorized' }),
        };
      }
      if (url.includes('/api/registry/validate-code') && rawBody.includes('SLOWCODE')) {
        signals.slow = signal;
        return new Promise(() => {});
      }
      if (url.includes('/api/registry/validate-code') && rawBody.includes('FASTCODE')) {
        signals.fast = signal;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            valid: true,
            guestName: 'Jane Fairfax',
            code: 'FASTCODE',
          }),
        };
      }
      if (url.includes('/api/guest/address') && signals.fast) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Jane Fairfax',
              code: 'FASTCODE',
              addressLine1: 'Highbury House',
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    render(<GuestAddressPage />);

    // Wait for unauthenticated code form to show
    const input = await screen.findByLabelText('Invitation Code');
    const form = input.closest('form')!;

    // Submit SLOWCODE
    fireEvent.change(input, { target: { value: 'SLOWCODE' } });
    fireEvent.submit(form);

    await waitFor(() => {
      expect(signals.slow).not.toBeNull();
    });
    expect(signals.slow?.aborted).toBe(false);

    // User submits FASTCODE before SLOWCODE completes
    fireEvent.change(input, { target: { value: 'FASTCODE' } });
    fireEvent.submit(form);

    await waitFor(() => {
      expect(signals.fast).not.toBeNull();
    });

    // SLOWCODE request was aborted!
    expect(signals.slow?.aborted).toBe(true);
    expect(signals.fast?.aborted).toBe(false);

    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith('Welcome Jane Fairfax!', 'success');
    });
    expect(await screen.findByText('Mailing Address')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Highbury House')).toBeInTheDocument();
  });

  it('preserves form inputs and keeps form mounted when network fails during address save', async () => {
    // 1. Initial load authenticated
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Marianne Dashwood',
          code: 'AUTOPREAUTH26',
          addressLine1: 'Barton Cottage',
          city: 'Devon',
        },
      }),
    });

    render(<GuestAddressPage />);

    expect(await screen.findByText('Mailing Address')).toBeInTheDocument();
    const addressInput = screen.getByLabelText('Address Line 1');
    expect(addressInput).toHaveValue('Barton Cottage');

    // 2. User edits address
    fireEvent.change(addressInput, { target: { value: 'Cleveland Estate' } });
    expect(addressInput).toHaveValue('Cleveland Estate');

    // 3. Save fails due to transient 500 error
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({
        success: false,
        error: 'Database timeout',
      }),
    });

    const saveBtn = screen.getByRole('button', { name: /Save Mailing Address/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith('Database timeout', 'error');
    });

    // Form must remain mounted and user inputs must NOT be wiped!
    expect(screen.getByText('Mailing Address')).toBeInTheDocument();
    expect(screen.getByLabelText('Address Line 1')).toHaveValue('Cleveland Estate');

    // 4. Save fails due to network drop (TypeError)
    globalFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith('Failed to fetch', 'error');
    });

    // Form still mounted and inputs intact
    expect(screen.getByText('Mailing Address')).toBeInTheDocument();
    expect(screen.getByLabelText('Address Line 1')).toHaveValue('Cleveland Estate');

    // 5. Subsequent retry succeeds
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          addressLine1: 'Cleveland Estate',
          city: 'Devon',
        },
      }),
    });

    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith(
        'Your mailing address has been updated successfully!',
        'success'
      );
    });

    expect(screen.getByLabelText('Address Line 1')).toHaveValue('Cleveland Estate');
  });

  it('unseats session and returns to code prompt when save receives 401 Unauthorized', async () => {
    // 1. Initial load authenticated
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Marianne Dashwood',
          code: 'AUTOPREAUTH26',
          addressLine1: 'Barton Cottage',
        },
      }),
    });

    render(<GuestAddressPage />);

    expect(await screen.findByText('Mailing Address')).toBeInTheDocument();

    // 2. Save fails with 401
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({
        success: false,
        error: 'Unauthorized',
      }),
    });

    const saveBtn = screen.getByRole('button', { name: /Save Mailing Address/i });
    expect(saveBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Address Line 1'), {
      target: { value: 'Barton Park' },
    });
    expect(saveBtn).not.toBeDisabled();
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith(
        'Session expired. Please enter your invitation code.',
        'error'
      );
    });

    // Session is reset, returns to invitation code entry form
    expect(await screen.findByLabelText('Invitation Code')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Guest RSVP & Address Portal' })
    ).toBeInTheDocument();
  });

  it('renders both personalized RSVP controls (public + authorized private SubEvents) and mailing address form when visiting /guest?code=<valid_code>', async () => {
    window.history.pushState({}, '', '/guest?code=UNIFIED26');

    globalFetch.mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      const rawBody = typeof init?.body === 'string' ? init.body : '';
      if (
        url.includes('/api/registry/validate-code') &&
        init?.method === 'POST' &&
        rawBody.includes('UNIFIED26')
      ) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            valid: true,
            guestName: 'Elizabeth Bennet',
            code: 'UNIFIED26',
          }),
        };
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Elizabeth Bennet',
              code: 'UNIFIED26',
              addressLine1: 'Longbourn House',
              city: 'Meryton',
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: true,
            guestName: 'Elizabeth Bennet',
            plusOneAllocations: 1,
            data: [
              {
                id: 'se-pub',
                title: 'Wedding Ceremony',
                startTime: '2026-06-20T15:00:00.000Z',
                category: 'Ceremony',
                isPrivate: false,
                isReadOnly: false,
                userRsvp: null,
              },
              {
                id: 'se-priv',
                title: 'Private Rehearsal Dinner',
                startTime: '2026-06-19T18:00:00.000Z',
                category: 'Rehearsal',
                isPrivate: true,
                isReadOnly: false,
                userRsvp: { status: 'attending', plusOneCount: 1, dietaryNotes: '' },
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });

    render(<GuestAddressPage />);

    const primaryRsvpSection = await screen.findByTestId('guest-rsvp-primary-section');
    const secondaryAddressSection = screen.getByTestId('guest-address-secondary-section');

    // Verify RSVP section comes before secondary Mailing Address section in DOM order
    expect(
      primaryRsvpSection.compareDocumentPosition(secondaryAddressSection) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    expect(await screen.findByText('Wedding Ceremony')).toBeInTheDocument();
    expect(screen.getByText('Private Rehearsal Dinner')).toBeInTheDocument();
    expect(screen.getByTestId('rsvp-card-se-pub')).toBeInTheDocument();
    expect(screen.getByTestId('rsvp-card-se-priv')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Longbourn House')).toBeInTheDocument();
  });

  it('displays an accessible error alert (role="alert") and recovers via Retry when initial session verification fails with 5xx or network error', async () => {
    // 1. Initial GET /api/guest/address fails with 503
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({
        success: false,
        error: 'Gateway unavailable during session check.',
      }),
    });

    render(<GuestAddressPage />);

    const alertBanner = await screen.findByRole('alert');
    expect(alertBanner).toHaveTextContent('Gateway unavailable during session check.');

    const retryBtn = screen.getByRole('button', { name: /^Retry$/i });
    expect(retryBtn).toBeInTheDocument();

    // 2. Connection restored: GET /api/guest/address returns 200 authenticated
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Fitzwilliam Darcy',
          code: 'DARCY26',
          addressLine1: 'Pemberley',
        },
      }),
    });

    fireEvent.click(retryBtn);

    expect(await screen.findByText('Mailing Address')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Pemberley')).toBeInTheDocument();
  });

  it('opens passcode recovery help modal from inline Need Help? trigger near Invitation Code input', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: 'Unauthorized' }),
    });

    render(<GuestAddressPage />);

    const helpTrigger = await screen.findByRole('button', { name: /Need Help\?/i });
    helpTrigger.focus();
    fireEvent.click(helpTrigger);

    const dialog = await screen.findByRole('dialog', { name: /Guest Help & Support/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText(/Physical envelopes & paper mailers/i)).toBeInTheDocument();
    expect(screen.getByText(/Digital announcements & emails/i)).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(helpTrigger);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('renders the formatted deadline and venue timezone banner above the schedule while RSVPs remain open', async () => {
    globalFetch.mockImplementation(async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              isVerified: true,
              code: 'HARTFIELD26',
              guestName: 'Emma Woodhouse',
            },
          }),
        };
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Emma Woodhouse',
              code: 'HARTFIELD26',
              addressLine1: 'Hartfield Estate',
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: true,
            guestName: 'Emma Woodhouse',
            plusOneAllocations: 1,
            rsvpOpen: true,
            rsvpDeadlineDate: '2026-08-15',
            rsvpFormattedDeadline: 'August 15, 2026',
            timezone: 'America/Chicago',
            rsvpClosedMessage: 'Online RSVPs are closed.',
            data: [
              {
                id: 'se-1',
                title: 'Ceremony',
                startTime: '2026-09-19T16:00:00.000Z',
                category: 'Ceremony',
                isPrivate: false,
                isReadOnly: false,
                userRsvp: { status: 'attending', plusOneCount: 1, dietaryNotes: '' },
              },
            ],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    render(<GuestAddressPage />);

    const deadlineBanner = await screen.findByTestId('guest-rsvp-deadline-banner');
    expect(deadlineBanner).toHaveTextContent('August 15, 2026');
    expect(deadlineBanner).toHaveTextContent('Central Time (CT)');
    expect(screen.getByTestId('rsvp-card-se-1')).toBeInTheDocument();
  });

  it('renders the closed banner above the read-only schedule while keeping the mailing address form editable after RSVPs close', async () => {
    let addressPatchSaved = false;
    globalFetch.mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              isVerified: true,
              code: 'HARTFIELD26',
              guestName: 'Emma Woodhouse',
            },
          }),
        };
      }
      if (url.includes('/api/guest/address') && init?.method === 'PUT') {
        addressPatchSaved = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Emma Woodhouse',
              code: 'HARTFIELD26',
              addressLine1: 'Donwell Abbey',
            },
          }),
        };
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Emma Woodhouse',
              code: 'HARTFIELD26',
              addressLine1: 'Hartfield Estate',
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: true,
            guestName: 'Emma Woodhouse',
            plusOneAllocations: 1,
            rsvpOpen: false,
            rsvpDeadlineDate: '2026-08-15',
            rsvpFormattedDeadline: 'August 15, 2026',
            timezone: 'America/Chicago',
            rsvpClosedMessage: 'Online RSVPs have closed. Please email couple@example.com for meal changes.',
            data: [
              {
                id: 'se-1',
                title: 'Reception Dinner',
                startTime: '2026-09-19T18:00:00.000Z',
                category: 'Reception',
                isPrivate: false,
                isReadOnly: false,
                userRsvp: { status: 'attending', plusOneCount: 1, dietaryNotes: 'Nut allergy' },
              },
            ],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    render(<GuestAddressPage />);

    const closedBanner = await screen.findByTestId('guest-rsvp-closed-banner');
    expect(closedBanner).toHaveTextContent(
      'Online RSVPs have closed. Please email couple@example.com for meal changes.'
    );

    // Saved RSVP is displayed in read-only mode with no Save RSVP button
    const readOnlyCard = await screen.findByTestId('rsvp-readonly-se-1');
    expect(readOnlyCard).toHaveTextContent('Attending');
    expect(readOnlyCard).toHaveTextContent('1');
    expect(readOnlyCard).toHaveTextContent('Nut allergy');
    expect(screen.queryByRole('button', { name: /Save RSVP/i })).not.toBeInTheDocument();

    // Mailing address form remains editable and submittable
    const addressInput = screen.getByLabelText('Address Line 1') as HTMLInputElement;
    expect(addressInput).not.toBeDisabled();
    fireEvent.change(addressInput, { target: { value: 'Donwell Abbey' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Mailing Address/i }));

    await waitFor(() => {
      expect(addressPatchSaved).toBe(true);
    });
  });

  it('renders public schedule on /guest without calling /api/guest/address when session status is passcode, and shows guidance when shared passcode is entered', async () => {
    const calledUrls: string[] = [];
    globalFetch.mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      calledUrls.push(url);

      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'passcode',
              isVerified: false,
              invitationCode: null,
              code: null,
              guestName: null,
              hasPasscodeSession: true,
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: false,
            guestName: null,
            plusOneAllocations: null,
            rsvpOpen: true,
            rsvpDeadlineDate: '2026-08-15',
            rsvpFormattedDeadline: 'August 15, 2026',
            timezone: 'America/Los_Angeles',
            data: [
              {
                id: 'se-pub-1',
                title: 'Public Ceremony',
                startTime: '2026-09-19T22:00:00.000Z',
                category: 'Ceremony',
                isPrivate: false,
                isReadOnly: false,
                userRsvp: null,
              },
            ],
          }),
        };
      }
      if (url.includes('/api/registry/validate-code') && init?.method === 'POST') {
        const parsedBody =
          typeof init.body === 'string' && init.body ? JSON.parse(init.body) : {};
        if (parsedBody.code === 'WEDDING2026') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                valid: false,
                reason: 'shared_passcode',
                error: 'That is the shared website passcode. Please enter your unique household invitation code.',
              },
            }),
          };
        }
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    render(<GuestAddressPage />);

    expect(await screen.findByTestId('guest-public-schedule-section')).toBeInTheDocument();
    expect(await screen.findByText('Public Ceremony')).toBeInTheDocument();
    expect(screen.queryByTestId('rsvp-card-se-pub-1')).not.toBeInTheDocument();
    expect(calledUrls.some((u) => u.includes('/api/guest/address'))).toBe(false);

    // Switch to Enter Invite Code tab: entering the shared site passcode shows amber guidance instead of error alert
    fireEvent.click(screen.getByRole('tab', { name: /Enter Invite Code/i }));
    const codeInput = screen.getByLabelText('Invitation Code');
    fireEvent.change(codeInput, { target: { value: 'WEDDING2026' } });
    fireEvent.click(screen.getByRole('button', { name: /Access Guest Portal/i }));

    const guidance = await screen.findByTestId('guest-portal-passcode-guidance');
    expect(guidance).toHaveTextContent(/shared website passcode/i);
    expect(screen.queryByTestId('guest-portal-auth-error')).not.toBeInTheDocument();
  });

  it('clears household invitation session when Switch Household button is clicked', async () => {
    let switchedOut = false;
    globalFetch.mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/api/guest/session') && init?.method === 'DELETE') {
        switchedOut = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { status: 'passcode', isVerified: false, hasPasscodeSession: true },
          }),
        };
      }
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: switchedOut
              ? { status: 'passcode', isVerified: false, hasPasscodeSession: true }
              : {
                status: 'invitation',
                isVerified: true,
                code: 'DARCY26',
                guestName: 'Fitzwilliam Darcy',
                hasPasscodeSession: true,
              },
          }),
        };
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Fitzwilliam Darcy',
              code: 'DARCY26',
              addressLine1: 'Pemberley',
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: !switchedOut,
            guestName: switchedOut ? null : 'Fitzwilliam Darcy',
            plusOneAllocations: switchedOut ? null : 1,
            rsvpOpen: true,
            timezone: 'America/Los_Angeles',
            data: [],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });

    render(<GuestAddressPage />);

    const switchBtn = await screen.findByTestId('guest-switch-household-button');
    fireEvent.click(switchBtn);

    expect(await screen.findByRole('tab', { name: /Find by Name/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Full Name/i)).toBeInTheDocument();
    expect(switchedOut).toBe(true);
  });

  it('binds #guest-invitation-code to aria-invalid="true" and aria-describedby on failed validation and passes jest-axe', async () => {
    globalFetch
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ success: false, error: 'Unauthorized' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ success: false, error: 'Invitation code not found.' }),
      });

    const { container } = render(<GuestAddressPage />);

    const codeInput = (await screen.findByLabelText('Invitation Code')) as HTMLInputElement;
    expect(codeInput).toHaveAttribute('id', 'guest-invitation-code');
    expect(codeInput).toHaveAttribute('aria-invalid', 'false');

    fireEvent.change(codeInput, { target: { value: 'NOTVALID' } });
    fireEvent.click(screen.getByRole('button', { name: /Access Guest Portal/i }));

    const alertMsg = await screen.findByRole('alert');
    expect(alertMsg).toHaveTextContent('Invitation code not found.');
    expect(codeInput).toHaveAttribute('aria-invalid', 'true');
    expect(codeInput).toHaveAttribute('aria-describedby', alertMsg.id);
    expect(mockAddToast).not.toHaveBeenCalled();

    expect(await axe(container)).toHaveNoViolations();
  });

  it('exposes standard W3C postal autoComplete tokens on all six mailing address inputs and passes jest-axe', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          guestName: 'Elinor Dashwood',
          code: 'NORLAND26',
          addressLine1: '123 Main Street',
          addressLine2: 'Apt 4B',
          city: 'San Francisco',
          state: 'CA',
          zipCode: '94102',
          country: 'United States',
        },
      }),
    });

    const { container } = render(<GuestAddressPage />);

    expect(await screen.findByText('Mailing Address')).toBeInTheDocument();

    expect(screen.getByLabelText('Address Line 1')).toHaveAttribute('autocomplete', 'address-line1');
    expect(screen.getByLabelText('Address Line 2 (Optional)')).toHaveAttribute('autocomplete', 'address-line2');
    expect(screen.getByLabelText('City')).toHaveAttribute('autocomplete', 'address-level2');
    expect(screen.getByLabelText('State / Province / Region')).toHaveAttribute('autocomplete', 'address-level1');
    expect(screen.getByLabelText('ZIP / Postal Code')).toHaveAttribute('autocomplete', 'postal-code');
    expect(screen.getByLabelText('Country')).toHaveAttribute('autocomplete', 'country-name');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('locks portal submit, save, and retry buttons with busy instead of native disabled, retains focus on network failure, and focuses #guest-invitation-code on validation failure', async () => {
    const portalDeferred: {
      resolveValidate?: (val: unknown) => void;
      resolveSave?: (val: unknown) => void;
    } = {};

    globalFetch
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ success: false, error: 'Unauthorized' }),
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            portalDeferred.resolveValidate = resolve;
          })
      );

    const { container } = render(<GuestAddressPage />);

    const codeInput = (await screen.findByLabelText('Invitation Code')) as HTMLInputElement;
    const accessBtn = screen.getByRole('button', { name: /Access Guest Portal/i });

    // Empty submission focuses #guest-invitation-code
    accessBtn.focus();
    fireEvent.click(accessBtn);
    await waitFor(() => {
      expect(document.activeElement).toBe(codeInput);
    });
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    // Busy lock during code verification keeps focus on Access Guest Portal button
    fireEvent.change(codeInput, { target: { value: 'DARCY2026' } });
    accessBtn.focus();
    fireEvent.click(accessBtn);

    const verifyingBtn = screen.getByRole('button', { name: /Verifying Code/i });
    expect(document.activeElement).toBe(verifyingBtn);
    expect(verifyingBtn).not.toBeDisabled();
    expect(verifyingBtn).toHaveAttribute('aria-busy', 'true');
    expect(verifyingBtn).toHaveAttribute('aria-disabled', 'true');

    // Authenticate and load schedule + address
    globalFetch.mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/api/guest/address') && init?.method === 'PUT') {
        return new Promise((resolve) => {
          portalDeferred.resolveSave = resolve;
        });
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Fitzwilliam Darcy',
              code: 'DARCY2026',
              addressLine1: 'Pemberley',
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: true,
            guestName: 'Fitzwilliam Darcy',
            rsvpOpen: true,
            timezone: 'UTC',
            data: [],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    portalDeferred.resolveValidate?.({
      ok: true,
      status: 200,
      json: async () => ({
        valid: true,
        guestName: 'Fitzwilliam Darcy',
        code: 'DARCY2026',
      }),
    });

    expect(await screen.findByText('Mailing Address')).toBeInTheDocument();

    const saveBtn = screen.getByRole('button', { name: /Save Mailing Address/i });
    expect(saveBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Address Line 1'), {
      target: { value: 'Pemberley House' },
    });
    expect(saveBtn).not.toBeDisabled();
    saveBtn.focus();
    fireEvent.click(saveBtn);

    const savingBtn = screen.getByRole('button', { name: /^Saving\.\.\.$/i });
    expect(document.activeElement).toBe(savingBtn);
    expect(savingBtn).not.toBeDisabled();
    expect(savingBtn).toHaveAttribute('aria-busy', 'true');
    expect(savingBtn).toHaveAttribute('aria-disabled', 'true');

    // Fail address save with 500 -> trigger button retains focus and Retry Save uses busy prop
    portalDeferred.resolveSave?.({
      ok: false,
      status: 500,
      json: async () => ({
        success: false,
        error: 'Temporary database outage.',
      }),
    });

    expect(await screen.findByTestId('guest-address-save-error-alert')).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    const retrySaveBtn = screen.getByRole('button', { name: /Retry Save/i });
    expect(retrySaveBtn).not.toBeDisabled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('displays self-service sign-in link recovery on /guest code-entry card only when isMessagingActive is true', async () => {
    globalFetch.mockImplementation(async (input: unknown) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/recover')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            message:
              "If your details match an invited household with saved contact information, we've sent a personal one-click sign-in link.",
          }),
        };
      }
      return {
        ok: false,
        status: 401,
        json: async () => ({ success: false, error: 'Unauthorized' }),
      };
    });

    // When isMessagingActive is false (default), recovery form is hidden
    const { unmount } = render(<GuestAddressPage />);
    expect(await screen.findByLabelText('Invitation Code')).toBeInTheDocument();
    expect(screen.queryByTestId('guest-signin-link-recovery')).not.toBeInTheDocument();
    unmount();

    // When isMessagingActive is true, recovery form renders inside code-entry card and passes axe
    const { container } = render(
      <ThemeProvider config={{ isMessagingActive: true }}>
        <GuestAddressPage />
      </ThemeProvider>
    );

    expect(await screen.findByLabelText('Invitation Code')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: /Email or Text Me My Sign-In Link/i })
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Full Guest Name' }));
    const nameInput = screen.getByLabelText('Full Guest Name');
    expect(nameInput).toHaveAttribute('type', 'text');
    expect(nameInput).toHaveAttribute('autocomplete', 'name');
    fireEvent.change(nameInput, {
      target: { value: 'Marianne Dashwood' },
    });
    const sendBtn = screen.getByRole('button', { name: /Send Sign-In Link/i });
    sendBtn.focus();
    fireEvent.click(sendBtn);

    expect(await screen.findByTestId('guest-recovery-confirmation')).toHaveTextContent(
      /personal one-click sign-in link/i
    );
    expect(screen.getByRole('button', { name: /Try another email or guest name/i })).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('defaults passcode visitors to Find by Name tab, unlocks household in place, and passes jest-axe', async () => {
    globalFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { status: 'passcode', isVerified: false, hasPasscodeSession: true },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: false,
            guestName: null,
            rsvpOpen: true,
            timezone: 'America/Los_Angeles',
            data: [
              {
                id: 'se-pub-1',
                title: 'Public Ceremony',
                date: '2026-06-20T15:00:00.000Z',
                location: 'Main Hall',
                description: null,
                rsvpRequired: false,
              },
            ],
          }),
        };
      }
      if (url.includes('/api/guest/name-lookup') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}'));
        if (parsed.fullName === 'Eleanor Vance') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              status: 'authenticated',
              valid: true,
              guestName: 'Eleanor Vance',
              code: 'VANCE26',
              bootstrap: {
                guest: {
                  guestName: 'Eleanor Vance',
                  code: 'VANCE26',
                  addressLine1: '100 Garden Way',
                  city: 'Napa',
                  state: 'CA',
                  zipCode: '94558',
                },
                events: [],
              },
            }),
          };
        }
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });

    const { container } = render(
      <ThemeProvider config={{ rsvpAccessMode: 'PASSCODE_AND_NAME' }}>
        <GuestAddressPage />
      </ThemeProvider>
    );

    const findByNameTab = await screen.findByRole('tab', { name: /Find by Name/i });
    expect(findByNameTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('guest-public-schedule-section')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.change(screen.getByLabelText(/Full Name/i), {
      target: { value: 'Eleanor Vance' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Find My Household/i }));

    expect(await screen.findByText('Eleanor Vance')).toBeInTheDocument();
    expect(screen.getByTestId('guest-switch-household-button')).toBeInTheDocument();
  });

  it('prompts for secondary verifier on ambiguous name match and unlocks household after verification', async () => {
    globalFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { status: 'passcode', isVerified: false, hasPasscodeSession: true },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: false,
            rsvpOpen: true,
            timezone: 'America/Los_Angeles',
            data: [],
          }),
        };
      }
      if (url.includes('/api/guest/name-lookup') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}'));
        if (!parsed.verifier) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: false,
              status: 'disambiguation_required',
              requiresVerifier: true,
              message:
                'Multiple households match that name. Please enter a partner name, email, or postal code.',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            status: 'authenticated',
            valid: true,
            guestName: 'John & Sarah Smith',
            code: 'SMITH-NY',
            bootstrap: {
              guest: {
                guestName: 'John & Sarah Smith',
                code: 'SMITH-NY',
                addressLine1: '10 Broadway',
              },
              events: [],
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });

    const { container } = render(
      <ThemeProvider config={{ rsvpAccessMode: 'PASSCODE_AND_NAME' }}>
        <GuestAddressPage />
      </ThemeProvider>
    );

    const nameInput = await screen.findByLabelText(/Full Name/i);
    fireEvent.change(nameInput, { target: { value: 'John Smith' } });
    fireEvent.click(screen.getByRole('button', { name: /Find My Household/i }));

    expect(await screen.findByTestId('guest-name-lookup-disambiguation')).toBeInTheDocument();
    const verifierInput = screen.getByLabelText(/Partner.*Postal Code/i);
    expect(await axe(container)).toHaveNoViolations();

    // Submitting with a blank verifier displays an inline error, focuses the input, and sends no HTTP request
    const lookupCallsBeforeBlank = globalFetch.mock.calls.filter(([input]) =>
      String(input).includes('/api/guest/name-lookup')
    ).length;
    fireEvent.click(screen.getByRole('button', { name: /Verify|Confirm/i }));
    expect(
      await screen.findByText(
        /Please enter a partner name, email address, or postal code to confirm your household/i
      )
    ).toBeInTheDocument();
    expect(verifierInput).toHaveAttribute(
      'aria-describedby',
      expect.stringContaining('guest-lookup-verifier-error')
    );
    expect(document.activeElement).toBe(verifierInput);
    const lookupCallsAfterBlank = globalFetch.mock.calls.filter(([input]) =>
      String(input).includes('/api/guest/name-lookup')
    ).length;
    expect(lookupCallsAfterBlank).toBe(lookupCallsBeforeBlank);

    fireEvent.change(verifierInput, { target: { value: 'Sarah Smith' } });
    fireEvent.click(screen.getByRole('button', { name: /Verify|Confirm/i }));

    expect(await screen.findByText('John & Sarah Smith')).toBeInTheDocument();
    expect(screen.getByTestId('guest-switch-household-button')).toBeInTheDocument();
  });

  it('hides Find by Name tab when rsvpAccessMode is CODE_ONLY', async () => {
    globalFetch.mockImplementation(async (input: unknown) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { status: 'passcode', isVerified: false, hasPasscodeSession: true },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: false,
            rsvpOpen: true,
            timezone: 'America/Los_Angeles',
            data: [],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });

    render(
      <ThemeProvider config={{ rsvpAccessMode: 'CODE_ONLY' }}>
        <GuestAddressPage />
      </ThemeProvider>
    );

    expect(await screen.findByLabelText('Invitation Code')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Find by Name/i })).not.toBeInTheDocument();
  });

  it('shows Find by Name tab for unauthenticated visitors without a passcode session under OPEN_NAME_LOOKUP', async () => {
    globalFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { status: 'none', isVerified: false, hasPasscodeSession: false },
          }),
        };
      }
      if (url.includes('/api/guest/name-lookup') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            status: 'authenticated',
            valid: true,
            guestName: 'Eleanor Vance',
            code: 'VANCE26',
            bootstrap: {
              guest: {
                guestName: 'Eleanor Vance',
                code: 'VANCE26',
                addressLine1: '100 Garden Way',
              },
              events: [],
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });

    render(
      <ThemeProvider config={{ rsvpAccessMode: 'OPEN_NAME_LOOKUP', isMessagingActive: true }}>
        <GuestAddressPage />
      </ThemeProvider>
    );

    const findByNameTab = await screen.findByRole('tab', { name: /Find by Name/i });
    expect(findByNameTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('guest-signin-link-recovery')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Full Name on Invitation/i), {
      target: { value: 'Eleanor Vance' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Find My Household/i }));

    expect(await screen.findByText('Eleanor Vance')).toBeInTheDocument();
  });

  it('keeps venue timezone context visible in closed-RSVP, no-deadline authenticated, and passcode states without duplication', async () => {
    // 1. Authenticated guest with RSVPs closed sees timezone inside guest-rsvp-closed-banner
    globalFetch.mockImplementation(async (input: unknown) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              isVerified: true,
              code: 'CLOSED26',
              guestName: 'Anne Elliot',
            },
          }),
        };
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { guestName: 'Anne Elliot', code: 'CLOSED26', addressLine1: 'Kellynch Hall' },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: true,
            guestName: 'Anne Elliot',
            rsvpOpen: false,
            rsvpDeadlineDate: null,
            rsvpFormattedDeadline: null,
            timezone: 'America/Chicago',
            rsvpClosedMessage: 'Online RSVPs are closed.',
            data: [],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const { unmount: unmountClosed, container: closedContainer } = render(<GuestAddressPage />);
    const closedBanner = await screen.findByTestId('guest-rsvp-closed-banner');
    expect(closedBanner).toHaveTextContent('Central Time (CT)');
    expect(screen.getAllByTestId('guest-timezone-context')).toHaveLength(1);
    expect(await axe(closedContainer)).toHaveNoViolations();
    unmountClosed();

    // 2. Authenticated guest with RSVPs open and no RSVP deadline sees guest-timezone-context
    globalFetch.mockImplementation(async (input: unknown) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              isVerified: true,
              code: 'OPEN26',
              guestName: 'Anne Elliot',
            },
          }),
        };
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { guestName: 'Anne Elliot', code: 'OPEN26', addressLine1: 'Kellynch Hall' },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: true,
            guestName: 'Anne Elliot',
            rsvpOpen: true,
            rsvpDeadlineDate: null,
            rsvpFormattedDeadline: null,
            timezone: 'America/Los_Angeles',
            data: [],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const { unmount: unmountNoDeadline, container: noDeadlineContainer } = render(<GuestAddressPage />);
    await waitFor(() => {
      expect(screen.getByTestId('guest-timezone-context')).toHaveTextContent('Pacific Time (PT)');
    });
    expect(screen.queryByTestId('guest-rsvp-deadline-banner')).not.toBeInTheDocument();
    expect(await axe(noDeadlineContainer)).toHaveNoViolations();
    unmountNoDeadline();

    // 3. Passcode visitor with hideStatusBanner and no deadline sees timezone via InteractiveTimeline without duplication
    globalFetch.mockImplementation(async (input: unknown) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'passcode',
              isVerified: false,
              invitationCode: null,
              code: null,
              guestName: null,
              hasPasscodeSession: true,
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: false,
            rsvpOpen: true,
            rsvpDeadlineDate: null,
            rsvpFormattedDeadline: null,
            timezone: 'America/New_York',
            data: [
              {
                id: 'se-passcode-1',
                title: 'Garden Ceremony',
                startTime: '2026-09-19T20:00:00.000Z',
                endTime: '2026-09-19T21:00:00.000Z',
                category: 'Ceremony',
                isPrivate: false,
                isReadOnly: false,
                userRsvp: null,
              },
            ],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const { container: passcodeContainer } = render(<GuestAddressPage />);
    await waitFor(() => {
      expect(screen.getByTestId('timeline-timezone-context')).toHaveTextContent('Eastern Time (ET)');
    });
    expect(screen.queryByTestId('guest-timezone-context')).not.toBeInTheDocument();
    expect(screen.queryByTestId('guest-rsvp-deadline-banner')).not.toBeInTheDocument();
    expect(screen.getByText('4:00 PM – 5:00 PM EDT')).toBeInTheDocument();
    expect(await axe(passcodeContainer)).toHaveNoViolations();
  });

  it('renders roster 500 save error with Retry Save inside WorkspacePartyRail while leaving guest-address-save-error-alert hidden', async () => {
    let rosterAttempt = 0;
    globalFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              isVerified: true,
              invitationCode: 'ROSTERFAIL26',
              code: 'ROSTERFAIL26',
              guestName: 'Alex Rivera',
              householdName: 'Rivera Household',
              members: [
                {
                  id: 'm-1',
                  fullName: 'Alex Rivera',
                  firstName: 'Alex',
                  lastName: 'Rivera',
                  role: 'PRIMARY',
                  email: 'alex@example.com',
                  phone: null,
                  dietaryNotes: '',
                  tags: [],
                  displayOrder: 0,
                  seatNumber: null,
                },
              ],
            },
          }),
        };
      }
      if (url.includes('/api/guest/address') && init?.method === 'PUT') {
        rosterAttempt += 1;
        if (rosterAttempt === 1) {
          return {
            ok: false,
            status: 500,
            json: async () => ({
              success: false,
              error: 'Could not save party details. Please try again.',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Alex Rivera',
              householdName: 'Rivera Household',
              members: [
                {
                  id: 'm-1',
                  fullName: 'Alex Rivera',
                  firstName: 'Alex',
                  lastName: 'Rivera',
                  role: 'PRIMARY',
                  email: 'alex@example.com',
                  phone: null,
                  dietaryNotes: 'Nut-Free',
                  tags: [],
                  displayOrder: 0,
                  seatNumber: null,
                },
              ],
            },
          }),
        };
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Alex Rivera',
              code: 'ROSTERFAIL26',
              householdName: 'Rivera Household',
              members: [
                {
                  id: 'm-1',
                  fullName: 'Alex Rivera',
                  firstName: 'Alex',
                  lastName: 'Rivera',
                  role: 'PRIMARY',
                  email: 'alex@example.com',
                  phone: null,
                  dietaryNotes: '',
                  tags: [],
                  displayOrder: 0,
                  seatNumber: null,
                },
              ],
              addressLine1: '100 Main St',
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isGuest: true,
            guestName: 'Alex Rivera',
            rsvpOpen: true,
            timezone: 'America/Chicago',
            householdMembers: [
              {
                id: 'm-1',
                fullName: 'Alex Rivera',
                firstName: 'Alex',
                lastName: 'Rivera',
                role: 'PRIMARY',
                email: 'alex@example.com',
                phone: null,
                dietaryNotes: '',
                tags: [],
                displayOrder: 0,
              },
            ],
            data: [
              {
                id: 'se-1',
                title: 'Wedding Ceremony',
                startTime: '2026-09-19T20:00:00.000Z',
                endTime: '2026-09-19T21:00:00.000Z',
                isPrivate: false,
                isReadOnly: false,
                userRsvp: null,
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
    });

    const { container } = render(<GuestAddressPage />);

    const partyRail = await screen.findByTestId('household-party-rail');
    const dietaryInput = within(partyRail).getByLabelText(/Standing Allergies/i);
    fireEvent.change(dietaryInput, { target: { value: 'Nut-Free' } });

    const savePartyBtn = within(partyRail).getByTestId('save-party-roster-button');
    fireEvent.click(savePartyBtn);

    const rosterAlert = await within(partyRail).findByTestId('household-roster-save-error-alert');
    expect(rosterAlert).toHaveTextContent(/Could not save party details\. Please try again\./i);
    expect(screen.queryByTestId('guest-address-save-error-alert')).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    // Retry Save succeeds and clears the inline alert
    fireEvent.click(within(rosterAlert).getByTestId('retry-save-party-roster-button'));
    await waitFor(() => {
      expect(screen.queryByTestId('household-roster-save-error-alert')).not.toBeInTheDocument();
    });
    expect(rosterAttempt).toBe(2);
  });

  it('hands focus to #guest-mailing-address-heading on SAVE_SUCCESS before the submit button disables, and binds error alert + focus on SAVE_FAILURE', async () => {
    let addressPutCount = 0;
    globalFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { status: 'invitation', isVerified: true, code: 'VANCE26', guestName: 'Eleanor Vance' },
          }),
        };
      }
      if (url.includes('/api/guest/address') && init?.method === 'PUT') {
        addressPutCount += 1;
        if (addressPutCount === 1) {
          return {
            ok: false,
            status: 400,
            json: async () => ({
              success: false,
              error: 'Please check your postal code.',
              details: { zipCode: 'Invalid postal code.' },
            }),
          };
        }
        if (addressPutCount === 2) {
          return {
            ok: false,
            status: 500,
            json: async () => ({
              success: false,
              error: 'Could not save your mailing address. Please try again.',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              addressLine1: '123 Main Street',
              addressLine2: '',
              city: 'San Francisco',
              state: 'CA',
              zipCode: '94102',
              country: 'United States',
            },
          }),
        };
      }
      if (url.includes('/api/guest/address')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              guestName: 'Eleanor Vance',
              code: 'VANCE26',
              addressLine1: '',
              addressLine2: '',
              city: '',
              state: '',
              zipCode: '',
              country: '',
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, isGuest: true, rsvpOpen: true, data: [] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
    });

    render(<GuestAddressPage />);

    const line1 = await screen.findByLabelText('Address Line 1');
    const zip = screen.getByLabelText('ZIP / Postal Code');
    fireEvent.change(line1, { target: { value: '123 Main Street' } });
    fireEvent.change(zip, { target: { value: 'bad-zip' } });

    const saveBtn = screen.getByRole('button', { name: /Save Mailing Address/i });
    saveBtn.focus();
    fireEvent.click(saveBtn);

    // 1. Field-level SAVE_FAILURE binds id + aria-describedby and focuses #address-zip
    const fieldAlert = await screen.findByTestId('guest-address-save-error-alert');
    expect(fieldAlert).toHaveAttribute('id', 'guest-address-save-error-alert');
    expect(zip).toHaveAttribute('aria-invalid', 'true');
    expect(zip.getAttribute('aria-describedby')).toContain('guest-address-save-error-alert');
    expect(line1).toHaveAttribute('aria-invalid', 'false');
    await waitFor(() => {
      expect(document.activeElement).toBe(zip);
    });

    // 2. Form-level 500 SAVE_FAILURE marks all 6 inputs with state="error" & aria-describedby and focuses first invalid input
    fireEvent.change(zip, { target: { value: '94102' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Mailing Address/i }));

    const formAlert = await screen.findByTestId('guest-address-save-error-alert');
    expect(formAlert).toHaveAttribute('id', 'guest-address-save-error-alert');
    for (const label of [
      'Address Line 1',
      'Address Line 2 (Optional)',
      'City',
      'State / Province / Region',
      'ZIP / Postal Code',
      'Country',
    ]) {
      const input = screen.getByLabelText(label);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input.getAttribute('aria-describedby')).toContain('guest-address-save-error-alert');
    }
    await waitFor(() => {
      expect(document.activeElement).toBe(line1);
    });

    // 3. SAVE_SUCCESS hands focus to #guest-mailing-address-heading instead of document.body
    const retryBtn = screen.getByRole('button', { name: /Retry Save/i });
    retryBtn.focus();
    fireEvent.click(retryBtn);

    const heading = document.getElementById('guest-mailing-address-heading');
    expect(heading).not.toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Save Mailing Address/i })).toBeDisabled();
      expect(document.activeElement).toBe(heading);
    });
  });
});

describe('GuestPortalClient dynamic split, accessible placeholders, and intent preload', () => {
  beforeEach(() => {
    global.fetch = globalFetch;
    globalFetch.mockReset();
    mockAddToast.mockReset();
    window.history.pushState({}, '', '/guest');
  });

  it('registers HouseholdRsvpWorkspace and InteractiveTimeline behind next/dynamic with ssr: false and type-only ScheduleRsvpStatusInfo import', () => {
    const portalSource = fs.readFileSync(
      path.join(process.cwd(), 'src/app/guest/GuestPortalClient.tsx'),
      'utf8'
    );

    expect(portalSource).toContain("import dynamic from 'next/dynamic'");
    expect(portalSource).toContain(
      "import type { ScheduleRsvpStatusInfo } from '@/components/schedule/InteractiveTimeline'"
    );
    expect(portalSource).toContain("import('@/components/guest/HouseholdRsvpWorkspace')");
    expect(portalSource).toContain("import('@/components/schedule/InteractiveTimeline')");
    expect(portalSource).toMatch(/ssr:\s*false/);

    const staticRuntimeImportSpecifiers = Array.from(
      portalSource.matchAll(/^\s*import\s+(?!type\b)[\s\S]*?\sfrom\s+['"]([^'"]+)['"]/gm),
      (match) => match[1]
    );

    for (const specifier of staticRuntimeImportSpecifiers) {
      expect(specifier).not.toContain('HouseholdRsvpWorkspace');
      expect(specifier).not.toContain('useScheduleRsvpManager');
      expect(specifier).not.toContain('InteractiveTimeline');
    }

    expect(portalSource).toContain('function preloadHouseholdRsvpWorkspace()');
    expect(portalSource).toContain('function preloadInteractiveTimeline()');
    expect(portalSource).toMatch(
      /\.catch\(\(\)\s*=>\s*\{[\s\S]*?hasPrefetchedHouseholdRsvpWorkspace\s*=\s*false;[\s\S]*?householdRsvpWorkspacePrefetchPromise\s*=\s*null;[\s\S]*?\}\)/
    );
    expect(portalSource).toMatch(
      /\.catch\(\(\)\s*=>\s*\{[\s\S]*?hasPrefetchedInteractiveTimeline\s*=\s*false;[\s\S]*?interactiveTimelinePrefetchPromise\s*=\s*null;[\s\S]*?\}\)/
    );
  });

  it('configures ssr: false and accessible layout-shift-safe loading placeholders for both dynamic views', async () => {
    const capturedRegistrations: Array<{
      loaderSource: string;
      options?: { ssr?: boolean; loading?: () => ReactNode };
    }> = [];

    await jest.isolateModulesAsync(async () => {
      jest.doMock('next/dynamic', () => ({
        __esModule: true,
        default: (
          loader: () => Promise<unknown>,
          options?: { ssr?: boolean; loading?: () => ReactNode }
        ) => {
          capturedRegistrations.push({
            loaderSource: loader.toString(),
            options,
          });
          return function MockDynamicComponent() {
            return null;
          };
        },
      }));

      await import('../GuestPortalClient');
    });

    const rsvpRegistration = capturedRegistrations.find((entry) =>
      entry.loaderSource.includes('HouseholdRsvpWorkspace')
    );
    const timelineRegistration = capturedRegistrations.find((entry) =>
      entry.loaderSource.includes('InteractiveTimeline')
    );

    expect(rsvpRegistration?.options?.ssr).toBe(false);
    expect(typeof rsvpRegistration?.options?.loading).toBe('function');
    expect(timelineRegistration?.options?.ssr).toBe(false);
    expect(typeof timelineRegistration?.options?.loading).toBe('function');

    const { unmount: unmountRsvpLoading } = render(
      <>{rsvpRegistration?.options?.loading?.()}</>
    );
    const rsvpPlaceholder = screen.getByTestId('guest-rsvp-workspace-loading');
    expect(rsvpPlaceholder).toHaveAttribute('role', 'status');
    expect(rsvpPlaceholder).toHaveAttribute('aria-live', 'polite');
    expect(rsvpPlaceholder.className).toMatch(/min-h-\[/);
    expect(rsvpPlaceholder).toHaveTextContent(/Loading your household RSVPs/i);
    unmountRsvpLoading();

    const { unmount: unmountScheduleLoading } = render(
      <>{timelineRegistration?.options?.loading?.()}</>
    );
    const schedulePlaceholder = screen.getByTestId('guest-public-schedule-loading');
    expect(schedulePlaceholder).toHaveAttribute('role', 'status');
    expect(schedulePlaceholder).toHaveAttribute('aria-live', 'polite');
    expect(schedulePlaceholder.className).toMatch(/min-h-\[/);
    expect(schedulePlaceholder).toHaveTextContent(/Loading wedding schedule/i);
    unmountScheduleLoading();
  });

  it('idempotently caches preloadHouseholdRsvpWorkspace and retries after a transient chunk load failure', async () => {
    let importAttempts = 0;

    globalFetch.mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: 'Unauthorized' }),
    });

    await jest.isolateModulesAsync(async () => {
      jest.doMock('next/dynamic', () => ({
        __esModule: true,
        default: () =>
          function MockDynamicView() {
            return null;
          },
      }));

      jest.doMock('@/components/guest/HouseholdRsvpWorkspace', () => {
        importAttempts += 1;
        if (importAttempts === 1) {
          throw new Error('Transient RSVP chunk load error');
        }
        return {
          __esModule: true,
          HouseholdRsvpWorkspace: () => null,
        };
      });

      const { default: IsolatedGuestPortalClient } = await import('../GuestPortalClient');
      render(<IsolatedGuestPortalClient />);

      const codeInput = await screen.findByLabelText('Invitation Code');

      // 1st unlock intent (focus) triggers attempt #1 which fails and resets guard flag
      fireEvent.focus(codeInput);
      await waitFor(() => {
        expect(importAttempts).toBe(1);
      });

      // 2nd unlock intent (typing) retries because the failed attempt reset the guard flag
      fireEvent.change(codeInput, { target: { value: 'RETRY26' } });
      await waitFor(() => {
        expect(importAttempts).toBe(2);
      });

      // Subsequent unlock intent (typing again / submit) reuses cached promise without a 3rd attempt
      fireEvent.change(codeInput, { target: { value: 'RETRY26A' } });
      fireEvent.click(screen.getByRole('button', { name: /Access Guest Portal/i }));
      await waitFor(() => {
        expect(globalFetch).toHaveBeenCalled();
      });
      expect(importAttempts).toBe(2);
    });
  });

  it('prefetches HouseholdRsvpWorkspace on mount when ?code= pre-authentication starts', async () => {
    let importAttempts = 0;
    window.history.pushState({}, '', '/guest?code=PREFETCH26');

    globalFetch.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ success: false, error: 'Invalid code' }),
    });

    await jest.isolateModulesAsync(async () => {
      jest.doMock('next/dynamic', () => ({
        __esModule: true,
        default: () =>
          function MockDynamicView() {
            return null;
          },
      }));

      jest.doMock('@/components/guest/HouseholdRsvpWorkspace', () => {
        importAttempts += 1;
        return {
          __esModule: true,
          HouseholdRsvpWorkspace: () => null,
        };
      });

      const { default: IsolatedGuestPortalClient } = await import('../GuestPortalClient');
      render(<IsolatedGuestPortalClient />);

      await waitFor(() => {
        expect(importAttempts).toBe(1);
      });
    });
  });

  it('idempotently caches preloadInteractiveTimeline and retries after a transient chunk load failure for passcode sessions', async () => {
    let timelineImportAttempts = 0;

    await jest.isolateModulesAsync(async () => {
      jest.doMock('next/dynamic', () => ({
        __esModule: true,
        default: () =>
          function MockDynamicView() {
            return null;
          },
      }));

      jest.doMock('@/components/schedule/InteractiveTimeline', () => {
        timelineImportAttempts += 1;
        if (timelineImportAttempts === 1) {
          throw new Error('Transient timeline chunk load error');
        }
        return {
          __esModule: true,
          default: () => null,
        };
      });

      const { default: IsolatedGuestPortalClient } = await import('../GuestPortalClient');
      render(
        <IsolatedGuestPortalClient
          preloadedSession={{
            isGuest: true,
            invitationCode: 'PASSCODE26',
            guestName: 'Alex Morgan',
            householdName: 'Morgan Household',
            members: [],
            rsvpDraft: null,
            schedule: null,
            hasPasscodeSession: true,
          }}
        />
      );

      const switchBtn = await screen.findByTestId('guest-switch-household-button');

      // 1st intent (pointerEnter) triggers attempt #1 which fails and resets guard flag
      fireEvent.pointerEnter(switchBtn);
      await waitFor(() => {
        expect(timelineImportAttempts).toBe(1);
      });

      // 2nd intent (mouseEnter) retries because the failed attempt reset the guard flag
      fireEvent.mouseEnter(switchBtn);
      await waitFor(() => {
        expect(timelineImportAttempts).toBe(2);
      });

      // 3rd intent (focus) reuses cached promise without a 3rd import attempt
      fireEvent.focus(switchBtn);
      expect(timelineImportAttempts).toBe(2);
    });
  });
});
