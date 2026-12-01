import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import GuestError from '../error';
import GuestLoginError from '../login/error';
import GuestClaimError from '../claim/error';
import { ToastProvider } from '@/components/ui/ToastProvider';

describe('Guest Route Error Boundaries', () => {
  let consoleSpy: jest.SpyInstance;

  beforeEach(() => {
    consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  it('renders generalized guest portal error boundary with retry and return home actions', () => {
    const mockReset = jest.fn();
    const testError = new Error('Guest form failed');

    render(
      <ToastProvider>
        <GuestError error={testError} reset={mockReset} />
      </ToastProvider>
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Guest Portal Error' })).toBeInTheDocument();
    expect(screen.getAllByText(/loading the guest portal/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/mailing address portal/i)).not.toBeInTheDocument();

    const retryBtn = screen.getByRole('button', { name: 'Try Again' });
    expect(retryBtn).toBeInTheDocument();
    fireEvent.click(retryBtn);
    expect(mockReset).toHaveBeenCalledTimes(1);

    const homeLink = screen.getByRole('link', { name: 'Return Home' });
    expect(homeLink).toBeInTheDocument();
    expect(homeLink).toHaveAttribute('href', '/');
  });

  it('renders accurate guest sign-in error boundary copy on /guest/login', () => {
    const mockReset = jest.fn();
    const testError = new Error('Sign-in service unavailable');

    render(
      <ToastProvider>
        <GuestLoginError error={testError} reset={mockReset} />
      </ToastProvider>
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Guest Sign-In Error' })).toBeInTheDocument();
    expect(screen.getAllByText(/loading guest sign-in/i).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(mockReset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Return Home' })).toHaveAttribute('href', '/');
  });

  it('renders accurate gift reservation error boundary copy on /guest/claim', () => {
    const mockReset = jest.fn();
    const testError = new Error('Claim lookup failed');

    render(
      <ToastProvider>
        <GuestClaimError error={testError} reset={mockReset} />
      </ToastProvider>
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Gift Reservation Error' })).toBeInTheDocument();
    expect(screen.getAllByText(/verifying your gift reservation/i).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(mockReset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Return Home' })).toHaveAttribute('href', '/');
  });
});
