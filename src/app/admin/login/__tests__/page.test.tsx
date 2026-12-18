import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import LoginPage from '../page';
import { useRouter } from 'next/navigation';
import { DemoContext, type DemoContextValue } from '@/components/demo/DemoContext';

expect.extend(toHaveNoViolations);

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
}));

const globalWithFetch = global as unknown as { fetch?: typeof fetch };
const originalFetch = globalWithFetch.fetch;

describe('Admin Login Page', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    if (originalFetch) {
      globalWithFetch.fetch = originalFetch;
    } else {
      delete globalWithFetch.fetch;
    }
    jest.restoreAllMocks();
  });

  it('redirects to dashboard on successful login', async () => {
    const push = jest.fn();
    (useRouter as jest.Mock).mockReturnValue({ push });

    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue({
        ok: true,
        json: async () => ({ isAdmin: true }),
      } as unknown as Response);
    globalWithFetch.fetch = fetchMock;

    render(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText('••••••••'), {
      target: { value: 'secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    await waitFor(() => {
      expect(push).toHaveBeenCalledWith('/admin/dashboard');
    });
  });

  it('redirects to /admin/setup when login indicates requiresSetup is true', async () => {
    const push = jest.fn();
    (useRouter as jest.Mock).mockReturnValue({ push });

    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue({
        ok: true,
        json: async () => ({ isAdmin: true, requiresSetup: true }),
      } as unknown as Response);
    globalWithFetch.fetch = fetchMock;

    render(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText('••••••••'), {
      target: { value: 'secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    await waitFor(() => {
      expect(push).toHaveBeenCalledWith('/admin/setup');
    });
  });

  it('shows error message on failed login without reloading on HTTP 401 and restores focus to #password', async () => {
    const push = jest.fn();
    (useRouter as jest.Mock).mockReturnValue({ push });
    window.history.pushState({}, '', '/admin/login');

    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Invalid password.' }),
      } as unknown as Response);
    globalWithFetch.fetch = fetchMock;

    try {
      render(<LoginPage />);

      const passwordInput = screen.getByPlaceholderText('••••••••');
      const submitButton = screen.getByRole('button', { name: /login/i });
      fireEvent.change(passwordInput, {
        target: { value: 'wrong' },
      });
      submitButton.focus();
      fireEvent.click(submitButton);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveAttribute('id', 'login-error');
      expect(alert).toHaveTextContent('Invalid password.');
      expect(passwordInput).toHaveAttribute('aria-invalid', 'true');
      expect(passwordInput).toHaveAttribute('aria-describedby', 'login-error');
      await waitFor(() => {
        expect(passwordInput).toHaveFocus();
      });
      expect(push).not.toHaveBeenCalled();
    } finally {
      window.history.pushState({}, '', '/');
    }
  });

  it('keeps #login-error mounted and restores focus to #password on HTTP 429 rate-limit errors', async () => {
    const push = jest.fn();
    (useRouter as jest.Mock).mockReturnValue({ push });

    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue({
        ok: false,
        status: 429,
        json: async () => ({ error: 'Too many failed attempts. Please try again later.' }),
      } as unknown as Response);
    globalWithFetch.fetch = fetchMock;

    render(<LoginPage />);

    const passwordInput = screen.getByPlaceholderText('••••••••');
    const submitButton = screen.getByRole('button', { name: /login/i });
    fireEvent.change(passwordInput, { target: { value: 'wrong-again' } });
    submitButton.focus();
    fireEvent.click(submitButton);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Too many failed attempts. Please try again later.');
    expect(passwordInput).toHaveAttribute('aria-invalid', 'true');
    expect(passwordInput).toHaveAttribute('aria-describedby', 'login-error');
    await waitFor(() => {
      expect(passwordInput).toHaveFocus();
    });
    expect(push).not.toHaveBeenCalled();
  });

  it('shows network error message when fetch rejects', async () => {
    const push = jest.fn();
    (useRouter as jest.Mock).mockReturnValue({ push });

    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockRejectedValue(new Error('network'));
    globalWithFetch.fetch = fetchMock;

    render(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText('••••••••'), {
      target: { value: 'secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    expect(await screen.findByText('Network error.')).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it('disables button while logging in and restores after completion', async () => {
    const push = jest.fn();
    (useRouter as jest.Mock).mockReturnValue({ push });

    let resolveFetch: (value: Response) => void = () => {};
    const fetchPromise = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });

    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockReturnValue(fetchPromise);
    globalWithFetch.fetch = fetchMock;

    render(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText('••••••••'), {
      target: { value: 'secret' },
    });
    const button = screen.getByRole('button', { name: /login/i });
    fireEvent.click(button);

    await waitFor(() => {
      expect(button).toBeDisabled();
      expect(button).toHaveTextContent('Login'); // The text is still there, but wrapped in opacity-0 span. However JSDOM textContent might still see it.
    });

    resolveFetch({
      ok: false,
      json: async () => ({ error: 'Invalid password' }),
    } as unknown as Response);

    await waitFor(() => {
      expect(button).not.toBeDisabled();
      expect(button).toHaveTextContent('Login');
    });
  });

  it('toggles password visibility', () => {
    render(<LoginPage />);

    const passwordInput = screen.getByPlaceholderText('••••••••');
    expect(passwordInput).toHaveAttribute('type', 'password');

    const toggleButton = screen.getByLabelText(/show password/i);
    fireEvent.click(toggleButton);

    expect(passwordInput).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText(/hide password/i)).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/hide password/i));
    expect(passwordInput).toHaveAttribute('type', 'password');
  });

  it('meets WCAG 2.1 AA accessibility guidelines', async () => {
    const push = jest.fn();
    (useRouter as jest.Mock).mockReturnValue({ push });

    const fetchMock = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Invalid password' }),
      } as unknown as Response);
    globalWithFetch.fetch = fetchMock;

    const { container } = render(<LoginPage />);

    // 1. Check sequential focus and lack of autofocus
    const passwordInput = screen.getByPlaceholderText('••••••••');
    expect(passwordInput).not.toHaveAttribute('autoFocus');

    // 2. Back to home link contrast classes
    const backLink = screen.getByRole('link', { name: /back to home/i });
    expect(backLink).toHaveClass('text-gray-700');
    expect(backLink).toHaveClass('dark:text-gray-300');

    // 3. Title gradient light colors for dark mode contrast
    const title = screen.getByRole('heading', { name: /admin login/i });
    expect(title).toHaveClass('dark:from-primary-light');
    expect(title).toHaveClass('dark:to-secondary-light');

    // 4. Form input border for contrast
    expect(passwordInput).toHaveClass('dark:border-gray-400');

    // 5. Visibility toggle button contrast
    const toggleButton = screen.getByLabelText(/show password/i);
    expect(toggleButton).toHaveClass('dark:text-gray-400');

    // Submit and trigger error to check error message text contrast and focus restoration
    fireEvent.change(passwordInput, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    const errorMsg = await screen.findByRole('alert');
    expect(errorMsg).toHaveClass('text-red-700');
    expect(errorMsg).toHaveClass('dark:text-red-200');
    expect(errorMsg).toHaveClass('bg-red-50');
    expect(errorMsg).toHaveClass('dark:bg-red-900/30');
    await waitFor(() => {
      expect(passwordInput).toHaveFocus();
    });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders only the standard password form with zero demo copy when demo context is null', () => {
    render(<LoginPage />);

    expect(screen.queryByTestId('demo-admin-login-callout')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /continue as couple admin/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/any password works/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^login$/i })).toBeInTheDocument();
  });

  it('renders the inline demo shortcut in demo mode and activates Couple Admin on click', async () => {
    const push = jest.fn();
    (useRouter as jest.Mock).mockReturnValue({ push });
    const setPersona = jest.fn();
    const storageSpy = jest.spyOn(window, 'dispatchEvent');

    const demoValue = {
      isDemoMode: true,
      persona: 'guest',
      setPersona,
    } as unknown as DemoContextValue;

    const { container } = render(
      <DemoContext.Provider value={demoValue}>
        <LoginPage />
      </DemoContext.Provider>,
    );

    expect(screen.getByTestId('demo-admin-login-callout')).toBeInTheDocument();
    expect(
      screen.getByText(/interactive demo mode — no password required to explore the dashboard\./i),
    ).toBeInTheDocument();
    expect(screen.getByText(/any password works in demo mode\./i)).toBeInTheDocument();

    const continueButton = screen.getByRole('button', {
      name: /continue as couple admin/i,
    });
    expect(continueButton).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^login$/i })).toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(continueButton);

    expect(localStorage.getItem('isAdminLoggedIn')).toBe('true');
    expect(storageSpy).toHaveBeenCalledWith(expect.any(Event));
    expect(setPersona).toHaveBeenCalledWith('admin', {
      navigateTo: '/admin/dashboard',
    });
  });
});
