import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'jest-axe';
import { GuestSignInLinkRecovery } from '../GuestSignInLinkRecovery';

describe('GuestSignInLinkRecovery focus handoff and lookup modes', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('focuses inputRef on client validation, HTTP 429, HTTP 500, and network errors, focuses reset button on submit, and restores focus to inputRef on reset', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(<GuestSignInLinkRecovery headingLevel="h3" />);

    expect(
      await axe(container, { rules: { 'label-content-name-mismatch': { enabled: true } } })
    ).toHaveNoViolations();

    const input = screen.getByLabelText('Email Address');
    const submitBtn = screen.getByRole('button', { name: /Send Sign-In Link/i });

    // 1. Client validation error focuses inputRef
    submitBtn.focus();
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(input).toHaveFocus();
      expect(input).toHaveAttribute('aria-invalid', 'true');
    });

    // 2. HTTP 429 error focuses inputRef after busy state clears
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: async () => ({ error: 'Too many recovery requests. Please wait a minute.' }),
    });
    fireEvent.change(input, { target: { value: 'eleanor@example.org' } });
    submitBtn.focus();
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/Too many recovery requests/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(input).toHaveFocus();
      expect(input).not.toHaveAttribute('readonly');
    });

    // 3. HTTP 500 error focuses inputRef
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: 'Temporary server error.' }),
    });
    fireEvent.change(input, { target: { value: 'eleanor@example.org' } });
    submitBtn.focus();
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/Temporary server error/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(input).toHaveFocus();
    });

    // 4. Network rejection focuses inputRef
    fetchMock.mockRejectedValueOnce(new Error('Failed to fetch'));
    fireEvent.change(input, { target: { value: 'eleanor@example.org' } });
    submitBtn.focus();
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/Network error while requesting/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(input).toHaveFocus();
    });

    // 5. Mode toggle switches type and autoComplete between email and name without breaking lookup parsing
    fireEvent.click(screen.getByRole('button', { name: 'Full Guest Name' }));
    expect(screen.getByLabelText('Full Guest Name')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Full Guest Name')).toHaveAttribute('autocomplete', 'name');

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
      }),
    });
    fireEvent.change(input, { target: { value: 'Eleanor Vance' } });
    submitBtn.focus();
    fireEvent.click(submitBtn);

    // 6. Confirmation view focuses reset button
    const resetBtn = await screen.findByRole('button', {
      name: /Try another email or guest name/i,
    });
    expect(resetBtn).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);

    // 7. Reset button returns focus to remounted inputRef
    fireEvent.click(resetBtn);
    await waitFor(() => {
      expect(screen.getByLabelText('Full Guest Name')).toHaveFocus();
    });
  });

  it('renders a direct host contact link in the confirmation state when hostContactHref is provided and a fallback cue when omitted', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const onFocusHostContact = jest.fn();
    const { container, unmount } = render(
      <GuestSignInLinkRecovery
        headingLevel="h3"
        hostContactHref="#guest-login-host-contact"
        onFocusHostContact={onFocusHostContact}
      />
    );

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'eleanor@example.org' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send Sign-In Link/i }));

    const contactLink = await screen.findByRole('link', { name: /Contact the hosts below/i });
    expect(contactLink).toHaveAttribute('href', '#guest-login-host-contact');
    fireEvent.click(contactLink);
    expect(onFocusHostContact).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();

    unmount();

    render(<GuestSignInLinkRecovery headingLevel="h3" />);
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'eleanor@example.org' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send Sign-In Link/i }));

    const confirmation = await screen.findByTestId('guest-recovery-confirmation');
    expect(confirmation).toHaveTextContent(/Contact the hosts directly/i);
    expect(screen.queryByRole('link', { name: /Contact the hosts below/i })).not.toBeInTheDocument();
  });
});
