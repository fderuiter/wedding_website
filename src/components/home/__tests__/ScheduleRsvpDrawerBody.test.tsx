import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { ScheduleRsvpDrawerBody } from '../ScheduleRsvpDrawerBody';
import { ThemeProvider } from '@/components/ThemeProvider';
import { ToastProvider } from '@/components/ui/ToastProvider';
import {
  DemoContext,
  type DemoContextValue,
} from '@/components/demo/DemoContext';
import { ARCHETYPE_PRESETS } from '@/lib/sampleData/archetypes';

expect.extend(toHaveNoViolations);

const mockBootstrapResponse = {
  success: true,
  status: 'authenticated',
  valid: true,
  guestName: 'Eleanor Vance',
  code: 'VANCE26',
  bootstrap: {
    address: {
      addressLine1: '',
      addressLine2: '',
      city: '',
      state: '',
      zipCode: '',
      country: '',
    },
    householdName: 'The Vance Household',
    members: [
      {
        id: 'm-eleanor',
        fullName: 'Eleanor Vance',
        firstName: 'Eleanor',
        lastName: 'Vance',
        role: 'PRIMARY' as const,
        email: 'eleanor@example.org',
        phone: null,
        dietaryNotes: null,
        tags: [],
        displayOrder: 0,
        seatNumber: null,
      },
    ],
    rsvpDraft: null,
    schedule: {
      events: [
        {
          id: 'se-ceremony',
          title: 'Garden Ceremony',
          startTime: '2026-09-20T16:30:00.000Z',
          endTime: '2026-09-20T18:00:00.000Z',
          category: 'Ceremony',
          locationName: 'Meadowridge Estate',
          location: '',
          attireRules: null,
          description: '',
          isPrivate: false,
          isReadOnly: false,
          mealOptions: [],
          customQuestions: [],
          userRsvp: null,
        },
      ],
      plusOneAllocations: 0,
      savedPlusOneNames: [],
      rsvpOpen: true,
      rsvpDeadlineDate: '2026-09-01',
      rsvpFormattedDeadline: 'September 1, 2026',
      timezone: 'America/Los_Angeles',
      rsvpClosedMessage: null,
      showAddToCalendar: false,
    },
  },
};

function renderDrawer(options?: {
  rsvpAccessMode?: 'CODE_ONLY' | 'PASSCODE_AND_NAME' | 'OPEN_NAME_LOOKUP';
  isMessagingActive?: boolean;
}) {
  const onDirtyChange = jest.fn();
  const utils = render(
    <ThemeProvider
      config={{
        rsvpAccessMode: options?.rsvpAccessMode ?? 'OPEN_NAME_LOOKUP',
        isMessagingActive: options?.isMessagingActive ?? false,
      }}
    >
      <ToastProvider>
        <ScheduleRsvpDrawerBody
          timezone="America/Los_Angeles"
          onDirtyChange={onDirtyChange}
        />
      </ToastProvider>
    </ThemeProvider>
  );
  return { ...utils, onDirtyChange };
}

describe('ScheduleRsvpDrawerBody', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('defaults to Find by Name tab under OPEN_NAME_LOOKUP, unlocks HouseholdRsvpWorkspace, and passes jest-axe', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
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
        const parsed = JSON.parse(String(init.body || '{}'));
        expect(parsed.fullName).toBe('Eleanor Vance');
        return {
          ok: true,
          status: 200,
          json: async () => mockBootstrapResponse,
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const { container } = renderDrawer({
      rsvpAccessMode: 'OPEN_NAME_LOOKUP',
      isMessagingActive: true,
    });

    const signinPanel = await screen.findByTestId('schedule-rsvp-drawer-signin');
    expect(signinPanel).toBeInTheDocument();

    const findByNameTab = screen.getByRole('tab', { name: /Find by Name/i });
    const enterCodeTab = screen.getByRole('tab', { name: /Enter Invite Code/i });
    expect(findByNameTab).toHaveAttribute('aria-selected', 'true');
    expect(enterCodeTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByTestId('guest-signin-link-recovery')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Need Help\?/i })).toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();

    // Keyboard navigation switches between tabs cleanly
    findByNameTab.focus();
    fireEvent.keyDown(findByNameTab, { key: 'ArrowRight' });
    expect(enterCodeTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(enterCodeTab);

    fireEvent.keyDown(enterCodeTab, { key: 'ArrowLeft' });
    expect(findByNameTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(findByNameTab);

    // Unlock household by name
    fireEvent.change(screen.getByLabelText(/Full Name on Invitation/i), {
      target: { value: 'Eleanor Vance' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Find My Household/i }));

    const workspace = await screen.findByTestId('household-rsvp-workspace');
    expect(within(workspace).getByTestId('rsvp-card-se-ceremony')).toBeInTheDocument();
  });

  it('shows Find by Name tab under PASSCODE_AND_NAME for passcode visitors and hides it for non-passcode visitors', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: { status: 'passcode', isVerified: false, hasPasscodeSession: true },
      }),
    });

    const { unmount } = renderDrawer({ rsvpAccessMode: 'PASSCODE_AND_NAME' });

    expect(await screen.findByRole('tab', { name: /Find by Name/i })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByLabelText(/Full Name on Invitation/i)).toBeInTheDocument();
    unmount();

    // Without passcode session -> invitation code form only
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: { status: 'none', isVerified: false, hasPasscodeSession: false },
      }),
    });

    renderDrawer({ rsvpAccessMode: 'PASSCODE_AND_NAME' });

    expect(await screen.findByLabelText('Invitation Code')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Find by Name/i })).not.toBeInTheDocument();
  });

  it('hides Find by Name tab under CODE_ONLY even for passcode visitors', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: { status: 'passcode', isVerified: false, hasPasscodeSession: true },
      }),
    });

    renderDrawer({ rsvpAccessMode: 'CODE_ONLY', isMessagingActive: false });

    expect(await screen.findByLabelText('Invitation Code')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Find by Name/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('guest-signin-link-recovery')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Continue to Household RSVPs/i })
    ).toBeInTheDocument();
  });

  it('handles verifier disambiguation, focuses verifier input, and completes unlock on confirmation', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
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
        expect(parsed.verifier).toBe('94558');
        return {
          ok: true,
          status: 200,
          json: async () => mockBootstrapResponse,
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    renderDrawer({ rsvpAccessMode: 'OPEN_NAME_LOOKUP' });

    const nameInput = await screen.findByLabelText(/Full Name on Invitation/i);
    fireEvent.change(nameInput, { target: { value: 'Eleanor Vance' } });
    fireEvent.click(screen.getByRole('button', { name: /Find My Household/i }));

    expect(await screen.findByTestId('guest-name-lookup-disambiguation')).toBeInTheDocument();
    const verifierInput = screen.getByLabelText(/Partner Name, Email, or Postal Code/i);
    await waitFor(() => {
      expect(document.activeElement).toBe(verifierInput);
    });
    expect(
      screen.getByRole('button', { name: /Or enter your personal invitation code instead/i })
    ).toBeInTheDocument();

    fireEvent.change(verifierInput, { target: { value: '94558' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirm My Household/i }));

    expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();
  });

  it('renders error alert banner with working Retry button when state.status is error, and clears error on tab switch', async () => {
    const fetchMock = global.fetch as jest.Mock;
    let validateAttempts = 0;

    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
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
      if (url.includes('/api/registry/validate-code') && init?.method === 'POST') {
        validateAttempts += 1;
        if (validateAttempts === 1) {
          return {
            ok: false,
            status: 503,
            json: async () => ({ error: 'Temporary server issue. Please retry.' }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => mockBootstrapResponse,
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    renderDrawer({ rsvpAccessMode: 'OPEN_NAME_LOOKUP' });

    const enterCodeTab = await screen.findByRole('tab', { name: /Enter Invite Code/i });
    fireEvent.click(enterCodeTab);

    fireEvent.change(screen.getByLabelText('Invitation Code'), {
      target: { value: 'VANCE26' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Continue to Household RSVPs/i }));

    const errorAlert = await screen.findByTestId('guest-portal-error-alert');
    expect(errorAlert).toHaveTextContent(/Temporary server issue/i);

    const retryButton = within(errorAlert).getByRole('button', { name: /Retry/i });
    fireEvent.click(retryButton);

    expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();
    expect(validateAttempts).toBe(2);
  });

  it('displays codeGuidance notice when shared passcode is entered in invitation code field', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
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
      if (url.includes('/api/registry/validate-code') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            valid: false,
            reason: 'shared_passcode',
            error:
              'That looks like the shared website passcode. Please enter your personal household invitation code instead.',
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    renderDrawer({ rsvpAccessMode: 'CODE_ONLY' });

    fireEvent.change(await screen.findByLabelText('Invitation Code'), {
      target: { value: 'SITEPASS' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Continue to Household RSVPs/i }));

    const guidance = await screen.findByTestId('guest-portal-passcode-guidance');
    expect(guidance).toHaveTextContent(/shared website passcode/i);
  });

  it('renders dynamic placeholder and one-tap sample household chips in demo mode and unlocks workspace', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : String((input as { url?: string })?.url ?? '');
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
      if (url.includes('/api/registry/validate-code') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}'));
        expect(parsed.code).toBe('SMITH2026');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...mockBootstrapResponse,
            guestName: 'Mr. & Mrs. Robert Smith',
            code: 'SMITH2026',
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const demoValue: DemoContextValue = {
      isDemoMode: true,
      persona: 'guest',
      archetype: 'classic',
      themePreset: 'classic',
      isToolbarCollapsed: true,
      setupAuthenticated: false,
      configOverrides: {},
      activeModules: [],
      activeDataset: {
        guests: ARCHETYPE_PRESETS.classic.guests.map((guest) => ({
          id: guest.id,
          code: guest.code,
          guestName: guest.guestName,
          householdName: guest.householdName ?? null,
        })),
      } as DemoContextValue['activeDataset'],
      shippingAddress: {
        recipientName: '',
        addressLine1: '',
        addressLine2: '',
        city: '',
        state: '',
        zip: '',
        country: '',
        phone: '',
        deliveryNotes: '',
      },
      resetCounter: 0,
      setPersona: jest.fn(),
      setArchetype: jest.fn(),
      setThemePreset: jest.fn(),
      setToolbarCollapsed: jest.fn(),
      setSetupAuthenticated: jest.fn(),
      updateConfigOverrides: jest.fn(),
      applySampleSelection: jest.fn(),
      validateInviteCode: jest.fn().mockReturnValue(null),
      resetDemo: jest.fn(),
    };

    render(
      <DemoContext.Provider value={demoValue}>
        <ThemeProvider config={{ rsvpAccessMode: 'PASSCODE_AND_NAME' }}>
          <ToastProvider>
            <ScheduleRsvpDrawerBody
              timezone="America/Los_Angeles"
              onDirtyChange={jest.fn()}
            />
          </ToastProvider>
        </ThemeProvider>
      </DemoContext.Provider>
    );

    const codeInput = await screen.findByLabelText('Invitation Code');
    expect(codeInput).toHaveAttribute('placeholder', 'e.g. SMITH2026');

    const smithChip = screen.getByTestId('demo-sample-household-SMITH2026');
    fireEvent.click(smithChip);

    expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();
  });
});
