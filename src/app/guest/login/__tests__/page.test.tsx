import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import GuestLoginClient from '../GuestLoginClient';
import GuestLoginServerPage from '../page';
import { useRouter, useSearchParams } from 'next/navigation';
import { ThemeProvider } from '@/components/ThemeProvider';
import { getAppConfig } from '@/lib/config';
import { subscribeGuestSessionChanged } from '@/utils/guestSessionEvents';

expect.extend(toHaveNoViolations);

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
  useSearchParams: jest.fn(),
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

const GuestLoginPage = GuestLoginClient;

const globalWithFetch = global as unknown as { fetch?: typeof fetch };
const originalFetch = globalWithFetch.fetch;

describe('Guest Login Page with Unified Sign-In and Help Drawer', () => {
  const mockPush = jest.fn();
  const mockGetParam = jest.fn().mockReturnValue(null);

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetParam.mockReturnValue(null);
    (useRouter as jest.Mock).mockReturnValue({ push: mockPush });
    (useSearchParams as jest.Mock).mockReturnValue({ get: mockGetParam });
  });

  afterEach(() => {
    if (originalFetch) {
      globalWithFetch.fetch = originalFetch;
    } else {
      delete globalWithFetch.fetch;
    }
    jest.restoreAllMocks();
  });

  it('renders unified login form and help trigger button with no accessibility violations', async () => {
    const { container } = render(<GuestLoginPage />);

    expect(screen.getByRole('heading', { name: /guest portal/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/passcode or invitation code/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Enter passcode or invitation code')).toBeInTheDocument();

    const helpTrigger = screen.getByRole('button', { name: /need help finding your code\?/i });
    expect(helpTrigger).toBeInTheDocument();
    expect(helpTrigger).toHaveAttribute('aria-expanded', 'false');
    expect(helpTrigger).not.toHaveAttribute('aria-controls');

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('opens help drawer without unauthenticated lookup tab and hides mailto when contactEmail is not configured', async () => {
    const { container } = render(<GuestLoginPage />);

    const helpTrigger = screen.getByRole('button', { name: /need help finding your code\?/i });
    fireEvent.click(helpTrigger);

    expect(helpTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(helpTrigger).toHaveAttribute('aria-controls', 'guest-help-drawer');

    const drawer = screen.getByRole('dialog');
    expect(drawer).toBeInTheDocument();
    expect(drawer).toHaveAttribute('aria-modal', 'true');

    expect(screen.getByRole('heading', { name: /sign-in help/i })).toBeInTheDocument();
    expect(screen.getByText(/where to find your code:/i)).toBeInTheDocument();
    expect(screen.getByText(/check your physical wedding invitation/i)).toBeInTheDocument();

    // Unauthenticated lookup tab and internal technical copy must not appear
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /look up invitation/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/session hydrated/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/unauthorized/i)).not.toBeInTheDocument();

    // No mailto link or placeholder hosts@wedding.example when contactEmail is empty
    expect(screen.queryByRole('link', { name: /contact host/i })).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain('hosts@wedding.example');
    expect(screen.getByText(/please message the hosts directly/i)).toBeInTheDocument();

    expect(await axe(drawer)).toHaveNoViolations();
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('hides mailto link when contactEmail is invalid or set to placeholder hosts@wedding.example', () => {
    const { rerender, container } = render(
      <ThemeProvider config={{ contactEmail: 'hosts@wedding.example' }}>
        <GuestLoginPage />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /need help finding your code\?/i }));
    expect(screen.queryByRole('link', { name: /contact host/i })).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain('hosts@wedding.example');
    expect(screen.getByText(/please message the hosts directly/i)).toBeInTheDocument();

    rerender(
      <ThemeProvider config={{ contactEmail: 'not-an-email' }}>
        <GuestLoginPage />
      </ThemeProvider>
    );
    expect(screen.queryByRole('link', { name: /contact host/i })).not.toBeInTheDocument();
    expect(screen.getByText(/please message the hosts directly/i)).toBeInTheDocument();
  });

  it('renders working mailto link when a valid contactEmail is configured', async () => {
    const { container } = render(
      <ThemeProvider config={{ contactEmail: 'hosts@ourwedding.com' }}>
        <GuestLoginPage />
      </ThemeProvider>
    );

    const helpTrigger = screen.getByRole('button', { name: /need help finding your code\?/i });
    fireEvent.click(helpTrigger);

    const contactBtn = screen.getByRole('link', { name: /contact host/i });
    expect(contactBtn).toBeInTheDocument();
    expect(contactBtn).toHaveAttribute(
      'href',
      'mailto:hosts@ourwedding.com?subject=Guest%20Portal%20Sign-In%20Help'
    );
    expect(screen.queryByText(/please message the hosts directly/i)).not.toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('moves focus inside the dialog when opened', () => {
    render(<GuestLoginPage />);

    const helpTrigger = screen.getByRole('button', { name: /need help finding your code\?/i });
    fireEvent.click(helpTrigger);

    const closeBtn = screen.getByRole('button', { name: /close help drawer/i });
    expect(document.activeElement).toBe(closeBtn);
  });

  it('traps focus within drawer controls on Tab and Shift+Tab', () => {
    render(<GuestLoginPage />);

    const helpTrigger = screen.getByRole('button', { name: /need help finding your code\?/i });
    fireEvent.click(helpTrigger);

    const closeBtn = screen.getByRole('button', { name: /close help drawer/i });
    const gotItBtn = screen.getByRole('button', { name: /got it, thanks/i });

    expect(document.activeElement).toBe(closeBtn);

    gotItBtn.focus();
    expect(document.activeElement).toBe(gotItBtn);

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: false });
    expect(document.activeElement).toBe(closeBtn);

    closeBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(gotItBtn);
  });

  it('closes help drawer when clicking backdrop and restores focus', async () => {
    render(<GuestLoginPage />);

    const helpTrigger = screen.getByRole('button', { name: /need help finding your code\?/i });
    helpTrigger.focus();
    fireEvent.click(helpTrigger);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();

    fireEvent.click(dialog);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(helpTrigger);
  });

  it('closes help drawer when pressing Escape key', async () => {
    render(<GuestLoginPage />);

    const helpTrigger = screen.getByRole('button', { name: /need help finding your code\?/i });
    fireEvent.click(helpTrigger);

    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('restores focus to the trigger button when help drawer is closed', async () => {
    render(<GuestLoginPage />);

    const helpTrigger = screen.getByRole('button', { name: /need help finding your code\?/i });
    helpTrigger.focus();
    expect(document.activeElement).toBe(helpTrigger);

    fireEvent.click(helpTrigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    const closeBtn = screen.getByRole('button', { name: /close help drawer/i });
    fireEvent.click(closeBtn);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(helpTrigger);
  });

  it('closes help drawer when clicking close button or dismiss button', async () => {
    render(<GuestLoginPage />);

    const helpTrigger = screen.getByRole('button', { name: /need help finding your code\?/i });
    fireEvent.click(helpTrigger);

    expect(screen.getByRole('dialog')).toBeInTheDocument();

    const closeBtn = screen.getByRole('button', { name: /close help drawer/i });
    fireEvent.click(closeBtn);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(helpTrigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(helpTrigger);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    const gotItBtn = screen.getByRole('button', { name: /got it, thanks/i });
    fireEvent.click(gotItBtn);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('toggles code visibility when show/hide button is clicked', () => {
    render(<GuestLoginPage />);

    const input = screen.getByPlaceholderText('Enter passcode or invitation code');
    expect(input).toHaveAttribute('type', 'password');

    fireEvent.click(screen.getByRole('button', { name: /show code/i }));
    expect(input).toHaveAttribute('type', 'text');

    fireEvent.click(screen.getByRole('button', { name: /hide code/i }));
    expect(input).toHaveAttribute('type', 'password');
  });

  it('shows plain-language error alert and stays on /guest/login when code is unrecognized', async () => {
    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({
          success: false,
          error: 'Incorrect passcode or invitation code. Need help? Open the help drawer below for assistance.',
          helpPrompt: 'Need help finding your code? Open the help drawer below for instructions on how to reach the hosts.',
        }),
      } as unknown as Response);
    globalWithFetch.fetch = fetchMock;

    const { container } = render(<GuestLoginPage />);

    fireEvent.change(screen.getByPlaceholderText('Enter passcode or invitation code'), {
      target: { value: 'wrongcode' },
    });
    fireEvent.click(screen.getByRole('button', { name: /access portal/i }));

    const errorAlert = await screen.findByRole('alert');
    expect(errorAlert).toBeInTheDocument();
    expect(errorAlert).toHaveTextContent(/incorrect passcode or invitation code/i);
    expect(errorAlert).toHaveTextContent(/help drawer/i);
    expect(mockPush).not.toHaveBeenCalled();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('redirects to callbackUrl on successful sign-in with shared passcode or personal invitation code', async () => {
    mockGetParam.mockReturnValue('/rsvp');
    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, sessionType: 'invitation', guestName: 'Jordan Lee' }),
      } as unknown as Response);
    globalWithFetch.fetch = fetchMock;

    render(<GuestLoginPage />);

    fireEvent.change(screen.getByPlaceholderText('Enter passcode or invitation code'), {
      target: { value: 'love2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /access portal/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/guest/login',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ passcode: 'love2026' }),
        })
      );
      expect(mockPush).toHaveBeenCalledWith('/rsvp');
    });
  });

  it('prefills and auto-submits a valid code query parameter on load and strips code from browser history', async () => {
    window.history.replaceState({}, '', '/guest/login?callbackUrl=%2Fschedule&code=VALID2026');
    const replaceStateSpy = jest.spyOn(window.history, 'replaceState');
    mockGetParam.mockImplementation((key: string) => {
      if (key === 'code') return 'VALID2026';
      if (key === 'callbackUrl') return '/schedule';
      return null;
    });

    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, sessionType: 'invitation', guestName: 'Jordan Lee' }),
      } as unknown as Response);
    globalWithFetch.fetch = fetchMock;

    render(<GuestLoginPage />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/guest/login',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ passcode: 'VALID2026' }),
        })
      );
      expect(mockPush).toHaveBeenCalledWith('/schedule');
    });

    expect(replaceStateSpy).toHaveBeenCalledWith(
      expect.anything(),
      '',
      '/guest/login?callbackUrl=%2Fschedule'
    );

    replaceStateSpy.mockRestore();
    window.history.replaceState({}, '', '/');
  });

  it('shows an inline error and keeps the input prefilled and editable when an invalid or sample code is supplied on /guest/login', async () => {
    mockGetParam.mockImplementation((key: string) => {
      if (key === 'code') return 'SAMPLE2026';
      return null;
    });

    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({
          success: false,
          error: 'Incorrect passcode or invitation code. Please check your invitation and try again.',
        }),
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, sessionType: 'invitation', guestName: 'Real Guest' }),
      } as unknown as Response);
    globalWithFetch.fetch = fetchMock;

    render(<GuestLoginPage />);

    const errorAlert = await screen.findByRole('alert');
    expect(errorAlert).toHaveTextContent(/incorrect passcode or invitation code/i);

    const input = screen.getByPlaceholderText('Enter passcode or invitation code') as HTMLInputElement;
    expect(input).not.toBeDisabled();
    expect(input.value).toBe('SAMPLE2026');

    fireEvent.change(input, { target: { value: 'REALCODE26' } });
    expect(input.value).toBe('REALCODE26');

    fireEvent.click(screen.getByRole('button', { name: /access portal/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        '/api/guest/login',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ passcode: 'REALCODE26' }),
        })
      );
      expect(mockPush).toHaveBeenCalledWith('/');
    });
  });

  it('exposes autoComplete="current-password", renders visible busy text on submit, and keeps #passcode focused across failed sign-ins', async () => {
    let resolveLogin: ((value: Response) => void) | null = null;
    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            resolveLogin = resolve;
          })
      );
    globalWithFetch.fetch = fetchMock;

    const { container } = render(<GuestLoginPage />);

    const passcodeInput = screen.getByLabelText(/passcode or invitation code/i) as HTMLInputElement;
    expect(passcodeInput).toHaveAttribute('id', 'passcode');
    expect(passcodeInput).toHaveAttribute('autocomplete', 'current-password');
    expect(passcodeInput).toBeRequired();
    expect(passcodeInput).toHaveAttribute('aria-required', 'true');

    passcodeInput.focus();
    expect(document.activeElement).toBe(passcodeInput);

    fireEvent.change(passcodeInput, { target: { value: 'WRONGCODE' } });
    fireEvent.submit(passcodeInput.closest('form')!);

    // While request is in flight: #passcode is readOnly + aria-busy (never disabled/blurred), button shows visible busy text
    expect(document.activeElement).toBe(passcodeInput);
    expect(passcodeInput).not.toBeDisabled();
    expect(passcodeInput).toHaveAttribute('readonly');
    expect(passcodeInput).toHaveAttribute('aria-busy', 'true');

    const busySubmitButton = screen.getByRole('button', { name: /signing in\.\.\./i });
    expect(busySubmitButton).toBeInTheDocument();
    expect(busySubmitButton).toHaveAttribute('aria-busy', 'true');
    expect(busySubmitButton).toHaveTextContent('Signing in...');
    expect(busySubmitButton.querySelector('.opacity-0')).toBeNull();

    // Resolve with 401 failure
    resolveLogin!({
      ok: false,
      status: 401,
      json: async () => ({
        success: false,
        error: 'Incorrect passcode or invitation code. Please check your invitation and try again.',
      }),
    } as unknown as Response);

    const errorAlert = await screen.findByRole('alert');
    expect(errorAlert).toHaveAttribute('id', 'login-error');
    expect(passcodeInput).toHaveAttribute('aria-invalid', 'true');
    expect(passcodeInput).toHaveAttribute('aria-describedby', 'login-error');
    expect(passcodeInput).not.toHaveAttribute('readonly');
    expect(document.activeElement).toBe(passcodeInput);

    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders Back to Wedding Photos link when /api/guest/session returns status: photo_qr and hides it when status is none', async () => {
    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'photo_qr',
            isVerified: false,
            invitationCode: null,
            code: null,
            guestName: null,
            hasPasscodeSession: false,
          },
        }),
      } as unknown as Response);
    globalWithFetch.fetch = fetchMock;

    const { container, unmount } = render(<GuestLoginPage />);

    const backLink = await screen.findByTestId('back-to-wedding-photos-link');
    expect(backLink).toBeInTheDocument();
    expect(backLink).toHaveTextContent('Back to Wedding Photos');
    expect(backLink).toHaveAttribute('href', '/photos?tab=guest');
    expect(await axe(container)).toHaveNoViolations();

    unmount();

    // Verify link is hidden when status is none
    globalWithFetch.fetch = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            status: 'none',
            isVerified: false,
            invitationCode: null,
            code: null,
            guestName: null,
            hasPasscodeSession: false,
          },
        }),
      } as unknown as Response);

    render(<GuestLoginPage />);
    await waitFor(() => {
      expect(globalWithFetch.fetch).toHaveBeenCalledWith(
        '/api/guest/session',
        expect.any(Object)
      );
    });
    expect(screen.queryByTestId('back-to-wedding-photos-link')).not.toBeInTheDocument();
  });

  it('renders self-service sign-in link recovery form inside #guest-help-drawer when isMessagingActive is true and passes axe checks', async () => {
    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/guest/recover')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              message:
                "If your details match an invited household with saved contact information, we've sent a personal one-click sign-in link.",
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'none',
              isVerified: false,
              invitationCode: null,
              code: null,
              guestName: null,
              hasPasscodeSession: false,
            },
          }),
        } as unknown as Response;
      });
    globalWithFetch.fetch = fetchMock;

    const { container } = render(
      <ThemeProvider
        config={{
          isMessagingActive: true,
          contactEmail: 'hosts@ourwedding.com',
        }}
      >
        <GuestLoginPage />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /need help finding your code\?/i }));

    expect(
      screen.getByRole('heading', { level: 3, name: /email or text me my sign-in link/i })
    ).toBeInTheDocument();
    expect(screen.getByTestId('guest-login-host-contact-card')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /contact host/i })).toHaveAttribute(
      'href',
      'mailto:hosts@ourwedding.com?subject=Guest%20Portal%20Sign-In%20Help'
    );
    expect(await axe(container)).toHaveNoViolations();

    const recoveryInput = screen.getByLabelText('Email Address');
    expect(recoveryInput).toHaveAttribute('type', 'email');
    expect(recoveryInput).toHaveAttribute('autocomplete', 'email');
    const sendBtn = screen.getByRole('button', { name: /send sign-in link/i });

    // Rejects single-word surname client-side before network call and moves focus to input
    fireEvent.click(screen.getByRole('button', { name: 'Full Guest Name' }));
    expect(screen.getByLabelText('Full Guest Name')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Full Guest Name')).toHaveAttribute('autocomplete', 'name');
    fireEvent.change(recoveryInput, { target: { value: 'Vance' } });
    sendBtn.focus();
    fireEvent.click(sendBtn);
    expect(await screen.findByText(/first and last name/i)).toBeInTheDocument();
    expect(document.activeElement).toBe(recoveryInput);

    // Switch back to Email Address mode and submit valid email; focus lands on reset button inside #guest-help-drawer (NOT Close help drawer)
    fireEvent.click(screen.getByRole('button', { name: 'Email Address' }));
    expect(screen.getByLabelText('Email Address')).toHaveAttribute('type', 'email');
    expect(screen.getByLabelText('Email Address')).toHaveAttribute('autocomplete', 'email');
    fireEvent.change(recoveryInput, { target: { value: 'eleanor.vance@example.org' } });
    sendBtn.focus();
    fireEvent.click(sendBtn);

    const confirmation = await screen.findByTestId('guest-recovery-confirmation');
    expect(confirmation).toHaveAttribute('role', 'status');
    expect(confirmation).toHaveTextContent(/personal one-click sign-in link/i);
    expect(
      screen.getByRole('link', { name: /contact the hosts below/i })
    ).toHaveAttribute('href', '#guest-login-host-contact');
    const resetBtn = screen.getByRole('button', { name: /try another email or guest name/i });
    expect(document.activeElement).toBe(resetBtn);
    expect(document.activeElement).not.toBe(
      screen.getByRole('button', { name: /close help drawer/i })
    );
    expect(mockPush).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders a working Contact Host email link from the scoped server prop even when ThemeProvider contactEmail is redacted', async () => {
    const { container } = render(
      <ThemeProvider config={{ isMessagingActive: true, contactEmail: '' }}>
        <GuestLoginClient hostContactMailtoUrl="mailto:couple@ourwedding.org?subject=Guest%20Portal%20Sign-In%20Help" />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /need help finding your code\?/i }));

    expect(screen.getByTestId('guest-signin-link-recovery')).toBeInTheDocument();
    const contactLink = screen.getByRole('link', { name: /contact host/i });
    expect(contactLink).toHaveAttribute(
      'href',
      'mailto:couple@ourwedding.org?subject=Guest%20Portal%20Sign-In%20Help'
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows Find by Name tab on /guest/login in OPEN_NAME_LOOKUP mode and redirects on unique match', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        status: 'authenticated',
        valid: true,
        guestName: 'Eleanor Vance',
        code: 'VANCE26',
      }),
    });
    globalWithFetch.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(
      <ThemeProvider config={{ rsvpAccessMode: 'OPEN_NAME_LOOKUP' }}>
        <GuestLoginClient />
      </ThemeProvider>
    );

    const findTab = screen.getByRole('tab', { name: /Find by Name/i });
    fireEvent.click(findTab);
    expect(findTab).toHaveAttribute('aria-selected', 'true');

    const nameInput = screen.getByLabelText(/Full Name/i);
    fireEvent.change(nameInput, { target: { value: 'Eleanor Vance' } });
    fireEvent.click(screen.getByRole('button', { name: /Find My Household/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/guest/name-lookup',
        expect.objectContaining({
          method: 'POST',
        })
      );
      expect(mockPush).toHaveBeenCalledWith('/guest');
    });

    expect(await axe(container)).toHaveNoViolations();
  });

  it('hides Find by Name tab on /guest/login when rsvpAccessMode is CODE_ONLY and omits tabpanel role', async () => {
    const { container } = render(
      <ThemeProvider config={{ rsvpAccessMode: 'CODE_ONLY' }}>
        <GuestLoginClient />
      </ThemeProvider>
    );

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Find by Name/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();
    const codePanel = container.querySelector('#login-panel-code');
    expect(codePanel).toBeInTheDocument();
    expect(codePanel).not.toHaveAttribute('role');
    expect(codePanel).not.toHaveAttribute('aria-labelledby');
    expect(screen.getByLabelText(/passcode or invitation code/i)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('supports arrow, Home, and End keyboard navigation with roving tabIndex on /guest/login tabs', async () => {
    const { container } = render(
      <ThemeProvider config={{ rsvpAccessMode: 'OPEN_NAME_LOOKUP' }}>
        <GuestLoginClient />
      </ThemeProvider>
    );

    const codeTab = screen.getByRole('tab', { name: /Passcode \/ Code/i });
    const nameTab = screen.getByRole('tab', { name: /Find by Name/i });

    expect(codeTab).toHaveAttribute('id', 'login-tab-code');
    expect(codeTab).toHaveAttribute('aria-controls', 'login-panel-code');
    expect(codeTab).toHaveAttribute('aria-selected', 'true');
    expect(codeTab).toHaveAttribute('tabIndex', '0');

    expect(nameTab).toHaveAttribute('id', 'login-tab-name');
    expect(nameTab).toHaveAttribute('aria-controls', 'login-panel-name');
    expect(nameTab).toHaveAttribute('aria-selected', 'false');
    expect(nameTab).toHaveAttribute('tabIndex', '-1');

    const initialPanel = screen.getByRole('tabpanel');
    expect(initialPanel).toHaveAttribute('id', 'login-panel-code');
    expect(initialPanel).toHaveAttribute('aria-labelledby', 'login-tab-code');

    codeTab.focus();
    fireEvent.keyDown(codeTab, { key: 'ArrowRight' });
    expect(nameTab).toHaveFocus();
    expect(nameTab).toHaveAttribute('aria-selected', 'true');
    expect(nameTab).toHaveAttribute('tabIndex', '0');
    expect(codeTab).toHaveAttribute('tabIndex', '-1');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'login-panel-name');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'login-tab-name');

    fireEvent.keyDown(nameTab, { key: 'ArrowLeft' });
    expect(codeTab).toHaveFocus();
    expect(codeTab).toHaveAttribute('aria-selected', 'true');
    expect(codeTab).toHaveAttribute('tabIndex', '0');
    expect(nameTab).toHaveAttribute('tabIndex', '-1');

    fireEvent.keyDown(codeTab, { key: 'ArrowDown' });
    expect(nameTab).toHaveFocus();
    expect(nameTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(nameTab, { key: 'ArrowUp' });
    expect(codeTab).toHaveFocus();
    expect(codeTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(codeTab, { key: 'End' });
    expect(nameTab).toHaveFocus();
    expect(nameTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(nameTab, { key: 'Home' });
    expect(codeTab).toHaveFocus();
    expect(codeTab).toHaveAttribute('aria-selected', 'true');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('validates non-empty verifier locally without sending an HTTP request and opens guest-help-drawer from login-panel-name', async () => {
    const fetchMock = jest.fn().mockImplementation(async (input: unknown) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { status: 'passcode', hasPasscodeSession: true },
          }),
        };
      }
      if (url.includes('/api/guest/name-lookup')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: false,
            status: 'disambiguation_required',
            requiresVerifier: true,
            message:
              'Multiple households match that name. Please enter one additional detail such as a partner name, email address, or postal code to confirm your household.',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
    });
    globalWithFetch.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(
      <ThemeProvider config={{ rsvpAccessMode: 'OPEN_NAME_LOOKUP' }}>
        <GuestLoginClient />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole('tab', { name: /Find by Name/i }));
    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Jose Garcia' } });
    fireEvent.click(screen.getByRole('button', { name: /Find My Household/i }));

    expect(await screen.findByTestId('guest-login-disambiguation')).toBeInTheDocument();
    const verifierInput = screen.getByLabelText(/Partner Name, Email, or Postal Code/i);

    const lookupCallsBeforeBlankSubmit = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/api/guest/name-lookup')
    ).length;
    expect(lookupCallsBeforeBlankSubmit).toBe(1);

    // Submit with blank verifier -> inline error, focus stays on verifier, zero HTTP requests
    fireEvent.click(screen.getByRole('button', { name: /Confirm My Household/i }));

    const errorMessage = await screen.findByText(
      /Please enter a partner name, email address, or postal code to confirm your household/i
    );
    expect(errorMessage).toBeInTheDocument();
    expect(verifierInput).toHaveAttribute(
      'aria-describedby',
      expect.stringContaining('guest-login-verifier-error')
    );
    expect(verifierInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(verifierInput);

    const lookupCallsAfterBlankSubmit = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/api/guest/name-lookup')
    ).length;
    expect(lookupCallsAfterBlankSubmit).toBe(1);

    // Sign-In Help trigger inside login-panel-name opens guest-help-drawer and returns focus on close
    const helpTrigger = screen.getByRole('button', { name: /Need help finding your code\?/i });
    expect(helpTrigger).toBeInTheDocument();
    helpTrigger.focus();
    fireEvent.click(helpTrigger);

    const helpDrawer = await screen.findByRole('dialog', { name: /Sign-In Help/i });
    expect(helpDrawer).toHaveAttribute('id', 'guest-help-drawer');
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: /Close help drawer/i }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Sign-In Help/i })).not.toBeInTheDocument();
      expect(document.activeElement).toBe(helpTrigger);
    });
  });
});

describe('GuestLoginPage Server Component scoped contactEmail validation', () => {
  const mockPush = jest.fn();
  const mockGetParam = jest.fn().mockReturnValue(null);

  beforeEach(() => {
    jest.clearAllMocks();
    (useRouter as jest.Mock).mockReturnValue({ push: mockPush });
    (useSearchParams as jest.Mock).mockReturnValue({ get: mockGetParam });
  });

  it('reads contactEmail on the server and passes a validated mailto URL prop to GuestLoginClient', async () => {
    (getAppConfig as jest.Mock).mockResolvedValue({
      contactEmail: 'hosts@ourwedding.org',
    });

    const element = await GuestLoginServerPage();
    render(
      <ThemeProvider config={{ isMessagingActive: true, contactEmail: '' }}>
        {element}
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /need help finding your code\?/i }));

    const contactLink = screen.getByRole('link', { name: /contact host/i });
    expect(contactLink).toHaveAttribute(
      'href',
      'mailto:hosts@ourwedding.org?subject=Guest%20Portal%20Sign-In%20Help'
    );
  });

  it('rejects placeholder hosts@wedding.example and malformed contactEmail values on the server', async () => {
    for (const badEmail of ['hosts@wedding.example', 'HOSTS@WEDDING.EXAMPLE', 'invalid-email', '']) {
      (getAppConfig as jest.Mock).mockResolvedValue({
        contactEmail: badEmail,
      });

      const element = await GuestLoginServerPage();
      const { container, unmount } = render(
        <ThemeProvider config={{ isMessagingActive: false, contactEmail: '' }}>
          {element}
        </ThemeProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: /need help finding your code\?/i }));
      expect(screen.queryByRole('link', { name: /contact host/i })).not.toBeInTheDocument();
      expect(container.innerHTML).not.toContain('hosts@wedding.example');
      unmount();
    }
  });

  it('emits guest-session-changed alongside router.refresh() on successful invitation code and name-lookup sign-in, and keeps /api/guest/session fetch for clearPhotoSession=1', async () => {
    const mockRefresh = jest.fn();
    (useRouter as jest.Mock).mockReturnValue({ push: mockPush, refresh: mockRefresh });
    mockGetParam.mockImplementation((key: string) =>
      key === 'clearPhotoSession' ? '1' : null
    );

    const sessionListener = jest.fn();
    const unsubscribe = subscribeGuestSessionChanged(sessionListener);

    const fetchMock = jest.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'none', hasPasscodeSession: false }),
        };
      }
      if (url.includes('/api/guest/login')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, status: 'invitation' }),
        };
      }
      if (url.includes('/api/guest/name-lookup')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, valid: true, status: 'authenticated' }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });
    globalWithFetch.fetch = fetchMock as unknown as typeof fetch;

    try {
      const { unmount } = render(
        <ThemeProvider config={{ rsvpAccessMode: 'OPEN_NAME_LOOKUP' }}>
          <GuestLoginPage />
        </ThemeProvider>
      );

      // Verify /guest/login?clearPhotoSession=1 still calls /api/guest/session
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/guest/session',
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        );
      });

      // 1. Invitation code login emits notifyGuestSessionChanged + router.refresh()
      fireEvent.change(screen.getByLabelText(/passcode or invitation code/i), {
        target: { value: 'INVITE2026' },
      });
      fireEvent.click(screen.getByRole('button', { name: /access portal/i }));

      await waitFor(() => {
        expect(sessionListener).toHaveBeenCalledTimes(1);
        expect(mockRefresh).toHaveBeenCalledTimes(1);
      });
      unmount();

      // 2. Name-lookup login emits notifyGuestSessionChanged + router.refresh()
      render(
        <ThemeProvider config={{ rsvpAccessMode: 'OPEN_NAME_LOOKUP' }}>
          <GuestLoginPage />
        </ThemeProvider>
      );

      fireEvent.click(screen.getByRole('tab', { name: /find by name/i }));
      fireEvent.change(screen.getByLabelText(/full name on invitation/i), {
        target: { value: 'Eleanor Vance' },
      });
      fireEvent.click(screen.getByRole('button', { name: /find my household/i }));

      await waitFor(() => {
        expect(sessionListener).toHaveBeenCalledTimes(2);
        expect(mockRefresh).toHaveBeenCalledTimes(2);
      });
    } finally {
      unsubscribe();
    }
  });

  it('guards rapid double submits in Find by Name with busy button state and restores focus on network failure', async () => {
    const deferred: {
      resolve: ((value: unknown) => void) | null;
      reject: ((reason?: unknown) => void) | null;
    } = { resolve: null, reject: null };
    let lookupCalls = 0;

    const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { status: 'none' } }),
        } as unknown as Response;
      }
      if (url.includes('/api/guest/name-lookup') && init?.method === 'POST') {
        lookupCalls += 1;
        return new Promise((resolve, reject) => {
          deferred.resolve = resolve as (value: unknown) => void;
          deferred.reject = reject;
        }) as unknown as Promise<Response>;
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response;
    });

    try {
      render(
        <ThemeProvider config={{ rsvpAccessMode: 'OPEN_NAME_LOOKUP' }}>
          <GuestLoginClient />
        </ThemeProvider>
      );

      fireEvent.click(screen.getByRole('tab', { name: /Find by Name/i }));
      const nameInput = screen.getByLabelText(/Full Name on Invitation/i);
      fireEvent.change(nameInput, { target: { value: 'Eleanor Vance' } });

      const submitBtn = screen.getByRole('button', { name: /Find My Household/i });
      const form = submitBtn.closest('form')!;
      submitBtn.focus();

      // Trigger rapid duplicate submissions (e.g. double Enter / double click)
      fireEvent.submit(form);
      fireEvent.submit(form);
      fireEvent.click(submitBtn);

      expect(lookupCalls).toBe(1);
      const busyBtn = screen.getByRole('button', { name: /Finding Household/i });
      expect(busyBtn).not.toBeDisabled();
      expect(busyBtn).toHaveAttribute('aria-busy', 'true');
      expect(busyBtn).toHaveAttribute('aria-disabled', 'true');
      expect(document.activeElement).toBe(busyBtn);

      // Reject with network error -> focus returns to fullNameInputRef
      deferred.reject?.(new TypeError('Failed to fetch'));
      expect(
        await screen.findByText(/Something went wrong while looking up your household/i)
      ).toBeInTheDocument();
      await waitFor(() => {
        expect(document.activeElement).toBe(nameInput);
      });

      // Disambiguation verifier network failure -> focus returns to verifierInputRef
      fireEvent.submit(form);
      deferred.resolve?.({
        ok: true,
        status: 200,
        json: async () => ({
          success: false,
          requiresVerifier: true,
          message: 'Multiple households match that name.',
        }),
      });

      const verifierInput = await screen.findByLabelText(/Partner Name, Email, or Postal Code/i);
      fireEvent.change(verifierInput, { target: { value: '94102' } });
      fireEvent.submit(form);
      deferred.reject?.(new TypeError('Network offline'));

      expect(
        await screen.findByText(/Something went wrong while looking up your household/i)
      ).toBeInTheDocument();
      await waitFor(() => {
        expect(document.activeElement).toBe(verifierInput);
      });
    } finally {
      fetchMock.mockRestore();
    }
  });
});
