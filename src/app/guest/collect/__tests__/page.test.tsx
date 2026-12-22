import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import GuestAddressCollectPage from '../page';

expect.extend(toHaveNoViolations);

// Mock global fetch
const globalFetch = jest.fn();
global.fetch = globalFetch;

describe('GuestAddressCollectPage (/guest/collect)', () => {
  beforeEach(() => {
    globalFetch.mockReset();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    window.sessionStorage.clear();
  });

  test('renders form with all inputs and submit button', () => {
    render(<GuestAddressCollectPage />);

    expect(screen.getByText('Mailing Address Form')).toBeInTheDocument();
    expect(screen.getByLabelText(/Full Name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Full Name/i)).toHaveAttribute('autocomplete', 'name');
    expect(screen.getByLabelText(/Household Name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Email Address/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Email Address/i)).toHaveAttribute('autocomplete', 'email');
    expect(screen.getByLabelText(/Street Address Line 1/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Street Address Line 1/i)).toHaveAttribute('autocomplete', 'address-line1');
    expect(screen.getByLabelText(/Address Line 2/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Address Line 2/i)).toHaveAttribute('autocomplete', 'address-line2');
    expect(screen.getByLabelText(/City/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/City/i)).toHaveAttribute('autocomplete', 'address-level2');
    expect(screen.getByLabelText(/State \/ Province/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/State \/ Province/i)).toHaveAttribute('autocomplete', 'address-level1');
    expect(screen.getByLabelText(/ZIP \/ Postal Code/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/ZIP \/ Postal Code/i)).toHaveAttribute('autocomplete', 'postal-code');
    expect(screen.getByLabelText(/Country/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Country/i)).toHaveAttribute('autocomplete', 'country-name');
    expect(screen.getByLabelText(/Household Notes/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Submit Address/i })).toBeInTheDocument();
  });

  test('shows error message if submitted without guest name', async () => {
    render(<GuestAddressCollectPage />);

    const nameInput = screen.getByLabelText(/Full Name/i);
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '100 Main St' } });
    fireEvent.change(screen.getByLabelText(/City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });

    expect(nameInput).toHaveAttribute('aria-invalid', 'false');
    expect(nameInput).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const submitBtn = screen.getByRole('button', { name: /Submit Address/i });
    fireEvent.submit(submitBtn.closest('form')!);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Guest name is required and must be under 100 characters.');
    expect(alert).toHaveAttribute('id', 'guestName-error');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(alert).toHaveAttribute('aria-atomic', 'true');

    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput).toHaveAttribute('aria-describedby', 'guestName-error');
    expect(document.activeElement).toBe(nameInput);
    expect(globalFetch).not.toHaveBeenCalled();
  });

  test('submits valid form data and renders confirmation screen', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        message: 'Address submitted successfully.',
        data: { id: 'code-1', code: 'ABC12345', guestName: 'Alice Guest', partyTags: ['address-collection'] },
      }),
    });

    render(<GuestAddressCollectPage />);

    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Alice Guest' } });
    fireEvent.change(screen.getByLabelText(/Email Address/i), { target: { value: 'alice@example.com' } });
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '100 Main St' } });
    fireEvent.change(screen.getByLabelText(/City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });

    const submitBtn = screen.getByRole('button', { name: /Submit Address/i });
    fireEvent.submit(submitBtn.closest('form')!);

    await waitFor(() => {
      expect(globalFetch).toHaveBeenCalled();
      const calledArg = globalFetch.mock.calls[0][0];
      const url = typeof calledArg === 'string' ? calledArg : calledArg.url;
      expect(url).toContain('/api/guest/address/public');
    });

    await waitFor(() => {
      expect(screen.getByText('Address Received!')).toBeInTheDocument();
    });
    expect(screen.getByText(/Thank you for providing your mailing details/i)).toBeInTheDocument();
  });

  test('marks only email invalid when API returns field-level email error details', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: false,
      json: async () => ({
        success: false,
        error: 'Invalid email address.',
        details: {
          _errors: [],
          email: { _errors: ['Invalid email address.'] },
        },
      }),
    });

    const { container } = render(<GuestAddressCollectPage />);

    const nameInput = screen.getByLabelText(/Full Name/i);
    const emailInput = screen.getByLabelText(/Email Address/i);
    fireEvent.change(nameInput, { target: { value: 'Bob Guest' } });
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '100 Main St' } });
    fireEvent.change(screen.getByLabelText(/City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });
    fireEvent.change(emailInput, { target: { value: 'bob@example.com' } });

    const submitBtn = screen.getByRole('button', { name: /Submit Address/i });
    fireEvent.submit(submitBtn.closest('form')!);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Invalid email address.');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(alert).toHaveAttribute('aria-atomic', 'true');
    expect(container.querySelector('#address-collect-error')).not.toBeInTheDocument();

    expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    expect(emailInput).toHaveAttribute('aria-describedby', alert.id);
    expect(nameInput).toHaveAttribute('aria-invalid', 'false');
    expect(nameInput).not.toHaveAttribute('aria-describedby');

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();
  });

  test('renders general API error alert without marking guestName invalid', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: false,
      json: async () => ({
        success: false,
        error: 'Service temporarily unavailable. Please try again.',
      }),
    });

    render(<GuestAddressCollectPage />);

    const nameInput = screen.getByLabelText(/Full Name/i);
    const emailInput = screen.getByLabelText(/Email Address/i);
    fireEvent.change(nameInput, { target: { value: 'Bob Guest' } });
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '100 Main St' } });
    fireEvent.change(screen.getByLabelText(/City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });

    const submitBtn = screen.getByRole('button', { name: /Submit Address/i });
    fireEvent.submit(submitBtn.closest('form')!);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Service temporarily unavailable. Please try again.');
    expect(alert).toHaveAttribute('id', 'address-collect-error');
    expect(nameInput).toHaveAttribute('aria-invalid', 'false');
    expect(nameInput).not.toHaveAttribute('aria-describedby');
    expect(emailInput).toHaveAttribute('aria-invalid', 'false');
  });

  test('clears error alert and resets input aria attributes when editing after an error', async () => {
    render(<GuestAddressCollectPage />);

    const nameInput = screen.getByLabelText(/Full Name/i);
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '100 Main St' } });
    fireEvent.change(screen.getByLabelText(/City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });

    const submitBtn = screen.getByRole('button', { name: /Submit Address/i });
    fireEvent.submit(submitBtn.closest('form')!);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput).toHaveAttribute('aria-describedby', 'guestName-error');

    fireEvent.change(nameInput, { target: { value: 'Alice' } });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(nameInput).toHaveAttribute('aria-invalid', 'false');
    expect(nameInput).not.toHaveAttribute('aria-describedby');
  });

  test('resets form when clicking "Submit Another Address"', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        message: 'Address submitted successfully.',
      }),
    });

    render(<GuestAddressCollectPage />);

    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Charlie Guest' } });
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '100 Main St' } });
    fireEvent.change(screen.getByLabelText(/City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });
    const submitBtn = screen.getByRole('button', { name: /Submit Address/i });
    fireEvent.submit(submitBtn.closest('form')!);

    await waitFor(() => {
      expect(screen.getByText('Address Received!')).toBeInTheDocument();
    });

    const anotherBtn = screen.getByRole('button', { name: /Submit Another Address/i });
    fireEvent.click(anotherBtn);

    await waitFor(() => {
      expect(screen.getByText('Mailing Address Form')).toBeInTheDocument();
    });
    expect(screen.getByLabelText(/Full Name/i)).toHaveValue('');
  });

  test('renders container and card with semantic theme utility classes and without nested main', async () => {
    const { container } = render(<GuestAddressCollectPage />);

    expect(container.querySelector('main')).toBeNull();
    const rootContainer = container.firstElementChild as HTMLElement;
    expect(rootContainer).toHaveClass('bg-container');
    expect(rootContainer.className).not.toContain('bg-gray-50');

    const cardElement = screen.getByText('Mailing Address Form').closest('div.rounded-2xl');
    expect(cardElement).toHaveClass('bg-card');
    expect(cardElement).toHaveClass('border-card-border');
    expect(cardElement?.className).not.toContain('bg-white');
    expect(cardElement?.className).not.toContain('border-gray-100');

    const heading = screen.getByText('Mailing Address Form');
    expect(heading).toHaveClass('text-heading');
  });

  test('renders inline Need Help? trigger that opens contextual help dialog and restores focus on Escape', async () => {
    render(<GuestAddressCollectPage />);

    const helpTrigger = screen.getByRole('button', { name: /Need Help\?/i });
    helpTrigger.focus();
    fireEvent.click(helpTrigger);

    const dialog = await screen.findByRole('dialog', { name: /Guest Help & Support/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText(/Physical envelopes & paper mailers/i)).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(helpTrigger);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  test('marks street, city, state, and postal code inputs required and surfaces field validation messages on client and HTTP 400', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({
        success: false,
        error: 'Street address is required',
        details: {
          _errors: [],
          addressLine1: { _errors: ['Street address could not be verified'] },
          city: { _errors: ['City could not be verified'] },
          state: { _errors: ['State or province is invalid'] },
          zipCode: { _errors: ['ZIP or postal code is invalid'] },
        },
      }),
    });

    render(<GuestAddressCollectPage />);

    const streetInput = screen.getByLabelText(/Street Address Line 1/i);
    const cityInput = screen.getByLabelText(/City/i);
    const stateInput = screen.getByLabelText(/State \/ Province/i);
    const zipInput = screen.getByLabelText(/ZIP \/ Postal Code/i);

    expect(streetInput).toBeRequired();
    expect(cityInput).toBeRequired();
    expect(stateInput).toBeRequired();
    expect(zipInput).toBeRequired();

    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Postal Missing Guest' } });
    fireEvent.submit(screen.getByRole('button', { name: /Submit Address/i }).closest('form')!);

    expect(await screen.findByText('Street address is required.')).toBeInTheDocument();
    expect(screen.getByText('City is required.')).toBeInTheDocument();
    expect(screen.getByText('State / Province is required.')).toBeInTheDocument();
    expect(screen.getByText('ZIP / Postal code is required.')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(streetInput).toHaveAttribute('aria-invalid', 'true');
    expect(cityInput).toHaveAttribute('aria-invalid', 'true');
    expect(stateInput).toHaveAttribute('aria-invalid', 'true');
    expect(zipInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(streetInput);
    expect(globalFetch).not.toHaveBeenCalled();

    fireEvent.change(streetInput, { target: { value: '123 Main St' } });
    fireEvent.change(cityInput, { target: { value: 'Denver' } });
    fireEvent.change(stateInput, { target: { value: 'CO' } });
    fireEvent.change(zipInput, { target: { value: '80202' } });
    fireEvent.submit(screen.getByRole('button', { name: /Submit Address/i }).closest('form')!);

    expect(await screen.findByText('Street address could not be verified')).toBeInTheDocument();
    expect(screen.getByText('City could not be verified')).toBeInTheDocument();
    expect(screen.getByText('State or province is invalid')).toBeInTheDocument();
    expect(screen.getByText('ZIP or postal code is invalid')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  test('hides all five required asterisks with aria-hidden="true", deduplicates empty-submit errors to a single role="alert" without duplicate IDs, locks busy controls without dropping focus, and preserves #website honeypot', async () => {
    const submitDeferred: { resolve?: (val: unknown) => void } = {};
    globalFetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          submitDeferred.resolve = resolve;
        })
    );

    const { container } = render(<GuestAddressCollectPage />);

    const nameInput = screen.getByLabelText(/Full Name/i);
    const streetInput = screen.getByLabelText(/Street Address Line 1/i);
    const cityInput = screen.getByLabelText(/City/i);
    const stateInput = screen.getByLabelText(/State \/ Province/i);
    const zipInput = screen.getByLabelText(/ZIP \/ Postal Code/i);

    for (const requiredInput of [nameInput, streetInput, cityInput, stateInput, zipInput]) {
      expect(requiredInput).toBeRequired();
      expect(requiredInput).toHaveAttribute('aria-required', 'true');
    }

    const asterisks = Array.from(container.querySelectorAll('label span')).filter(
      (el) => el.textContent?.trim() === '*'
    );
    expect(asterisks).toHaveLength(5);
    asterisks.forEach((span) => {
      expect(span).toHaveAttribute('aria-hidden', 'true');
    });

    // Empty submission flags all 5 fields with unique IDs, focuses Full Name, and mounts only 1 alert
    const submitBtn = screen.getByRole('button', { name: /Submit Address/i });
    submitBtn.focus();
    fireEvent.submit(submitBtn.closest('form')!);

    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveAttribute('id', 'address-collect-error');
    expect(container.querySelectorAll('#address-collect-error')).toHaveLength(1);

    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput).toHaveAttribute('aria-describedby', 'guestName-error');
    expect(streetInput).toHaveAttribute('aria-describedby', 'addressLine1-error');
    expect(cityInput).toHaveAttribute('aria-describedby', 'city-error');
    expect(stateInput).toHaveAttribute('aria-describedby', 'state-error');
    expect(zipInput).toHaveAttribute('aria-describedby', 'zipCode-error');
    expect(document.activeElement).toBe(nameInput);
    expect(await axe(container)).toHaveNoViolations();

    // Fill valid address and verify busy lock keeps focus on submit button and ignores duplicate submit
    fireEvent.change(nameInput, { target: { value: 'Jane Doe' } });
    fireEvent.change(streetInput, { target: { value: '100 Main St' } });
    fireEvent.change(cityInput, { target: { value: 'Denver' } });
    fireEvent.change(stateInput, { target: { value: 'CO' } });
    fireEvent.change(zipInput, { target: { value: '80202' } });

    submitBtn.focus();
    fireEvent.submit(submitBtn.closest('form')!);

    const busyBtn = screen.getByRole('button', { name: /Submitting Address/i });
    expect(document.activeElement).toBe(busyBtn);
    expect(busyBtn).not.toBeDisabled();
    expect(busyBtn).toHaveAttribute('aria-busy', 'true');
    expect(busyBtn).toHaveAttribute('aria-disabled', 'true');
    expect(nameInput).toHaveAttribute('readonly');
    expect(nameInput).toHaveAttribute('aria-busy', 'true');

    await waitFor(() => {
      expect(globalFetch).toHaveBeenCalledTimes(1);
    });

    // Duplicate submit while busy is ignored
    fireEvent.submit(busyBtn.closest('form')!);
    expect(globalFetch).toHaveBeenCalledTimes(1);

    submitDeferred.resolve?.({
      ok: true,
      json: async () => ({
        success: true,
        message: 'Address submitted successfully.',
      }),
    });

    expect(await screen.findByText('Address Received!')).toBeInTheDocument();

    // Reset and verify #website honeypot bypasses client error hints so server honeypot handles bots
    fireEvent.click(screen.getByRole('button', { name: /Submit Another Address/i }));
    globalFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, message: 'Address submitted successfully.' }),
    });
    const honeypot = container.querySelector('#website') as HTMLInputElement;
    expect(honeypot).toBeInTheDocument();
    fireEvent.change(honeypot, { target: { value: 'https://spam.example' } });
    fireEvent.submit(screen.getByRole('button', { name: /Submit Address/i }).closest('form')!);
    await waitFor(() => {
      expect(globalFetch).toHaveBeenCalledTimes(2);
    });
  });

  test('manages focus handoff and polite status announcements across partner/child row toggles, submission, and reset without dropping to document.body', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, message: 'Address submitted successfully.' }),
    });

    render(<GuestAddressCollectPage />);

    const liveStatus = screen.getByTestId('address-collect-status');
    expect(liveStatus).toHaveAttribute('role', 'status');
    expect(liveStatus).toHaveAttribute('aria-live', 'polite');

    // + Add Partner / Spouse focuses #partner-fullName
    const addPartnerBtn = screen.getByTestId('collect-add-partner-button');
    addPartnerBtn.focus();
    fireEvent.click(addPartnerBtn);
    expect(document.getElementById('partner-fullName')).toHaveFocus();
    expect(liveStatus).toHaveTextContent(/partner or spouse section added/i);

    // Remove Partner restores focus to + Add Partner / Spouse
    const removePartnerBtn = screen.getByRole('button', { name: /Remove Partner/i });
    removePartnerBtn.focus();
    fireEvent.click(removePartnerBtn);
    expect(screen.getByTestId('collect-add-partner-button')).toHaveFocus();
    expect(liveStatus).toHaveTextContent(/partner or spouse section removed/i);

    // + Add Child focuses new child's Full Name input; Remove Child focuses successor or + Add Child
    const addChildBtn = screen.getByTestId('collect-add-child-button');
    addChildBtn.focus();
    fireEvent.click(addChildBtn);
    const child1Input = screen.getByLabelText('Child #1 Full Name');
    expect(child1Input).toHaveFocus();
    expect(liveStatus).toHaveTextContent(/Added Child #1/i);

    fireEvent.click(addChildBtn);
    expect(screen.getByLabelText('Child #2 Full Name')).toHaveFocus();

    const removeChild1Btn = screen.getByRole('button', { name: 'Remove Child #1' });
    removeChild1Btn.focus();
    fireEvent.click(removeChild1Btn);
    expect(screen.getByRole('button', { name: 'Remove Child #1' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Remove Child #1' }));
    expect(screen.getByTestId('collect-add-child-button')).toHaveFocus();

    // Submit valid form -> focuses Submit Another Address and announces polite status
    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Clara Bennet' } });
    fireEvent.change(screen.getByLabelText(/Street Address/i), { target: { value: '12 Park Ln' } });
    fireEvent.change(screen.getByLabelText(/^City/i), { target: { value: 'Bath' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'BA' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '12345' } });
    fireEvent.click(screen.getByRole('button', { name: /Submit Address/i }));

    const resetBtn = await screen.findByRole('button', { name: /Submit Another Address/i });
    expect(resetBtn).toHaveFocus();
    expect(liveStatus).toHaveTextContent(/Mailing address submitted successfully/i);

    // Reset form -> focuses Full Name input and announces reset
    fireEvent.click(resetBtn);
    expect(screen.getByLabelText(/Full Name/i)).toHaveFocus();
    expect(liveStatus).toHaveTextContent(/Mailing address form reset/i);
    expect(document.activeElement).not.toBe(document.body);
  });

  test('surfaces inline partner email/phone errors, deduplicates role="alert", clears on edit and partner removal, and focuses first invalid partner input', async () => {
    const { container } = render(<GuestAddressCollectPage />);

    fireEvent.change(screen.getByLabelText(/^Full Name/i), { target: { value: 'Jane Doe' } });
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '123 Main St' } });
    fireEvent.change(screen.getByLabelText(/^City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });

    fireEvent.click(screen.getByTestId('collect-add-partner-button'));
    const partnerName = screen.getByLabelText(/Partner Full Name/i);
    const partnerEmail = screen.getByLabelText(/Partner Email/i);
    const partnerPhone = screen.getByLabelText(/Partner Phone/i);

    fireEvent.change(partnerName, { target: { value: 'Alex Doe' } });
    fireEvent.change(partnerEmail, { target: { value: 'alex@invalid' } });
    fireEvent.change(partnerPhone, { target: { value: '123' } });

    fireEvent.submit(screen.getByRole('button', { name: /Submit Address/i }).closest('form')!);

    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveAttribute('id', 'address-collect-error');
    expect(alerts[0]).toHaveTextContent('Please correct the highlighted fields before submitting.');

    expect(partnerEmail).toHaveAttribute('aria-invalid', 'true');
    expect(partnerEmail).toHaveAttribute('aria-describedby', 'partner-email-error');
    expect(screen.getByText('Invalid email address.')).not.toHaveAttribute('role');

    expect(partnerPhone).toHaveAttribute('aria-invalid', 'true');
    expect(partnerPhone).toHaveAttribute('aria-describedby', 'partner-phone-error');
    expect(screen.getByText('Invalid phone number format.')).not.toHaveAttribute('role');

    expect(document.activeElement).toBe(partnerEmail);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();

    // Editing partner email clears only partner.email error
    fireEvent.change(partnerEmail, { target: { value: 'alex@example.com' } });
    expect(partnerEmail).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByText('Invalid email address.')).not.toBeInTheDocument();
    expect(partnerPhone).toHaveAttribute('aria-invalid', 'true');

    // Removing partner clears remaining partner.* errors and summary banner
    fireEvent.click(screen.getByRole('button', { name: /Remove Partner/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Invalid phone number format.')).not.toBeInTheDocument();
  });

  test('suppresses top summary banner when only a single nested partner error occurs so FormMessage acts as the sole role="alert"', async () => {
    const { container } = render(<GuestAddressCollectPage />);

    fireEvent.change(screen.getByLabelText(/^Full Name/i), { target: { value: 'Jane Doe' } });
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '123 Main St' } });
    fireEvent.change(screen.getByLabelText(/^City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });

    fireEvent.click(screen.getByTestId('collect-add-partner-button'));
    const partnerName = screen.getByLabelText(/Partner Full Name/i);
    const partnerEmail = screen.getByLabelText(/Partner Email/i);
    fireEvent.change(partnerName, { target: { value: 'Alex Doe' } });
    fireEvent.change(partnerEmail, { target: { value: 'alex@invalid' } });

    fireEvent.submit(screen.getByRole('button', { name: /Submit Address/i }).closest('form')!);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('id', 'partner-email-error');
    expect(alert).toHaveTextContent('Invalid email address.');
    expect(container.querySelector('#address-collect-error')).not.toBeInTheDocument();
    expect(partnerEmail).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(partnerEmail);
  });

  test('unifies manual empty partner/child name guards with nested field errors and re-indexes child errors on removal', async () => {
    render(<GuestAddressCollectPage />);

    fireEvent.change(screen.getByLabelText(/^Full Name/i), { target: { value: 'Jane Doe' } });
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '123 Main St' } });
    fireEvent.change(screen.getByLabelText(/^City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });

    // Add partner with email filled but name empty
    fireEvent.click(screen.getByTestId('collect-add-partner-button'));
    const partnerName = screen.getByLabelText(/Partner Full Name/i);
    const partnerEmail = screen.getByLabelText(/Partner Email/i);
    fireEvent.change(partnerEmail, { target: { value: 'alex@invalid' } });

    // Add two children: Child #1 has empty name, Child #2 has invalid dietary notes
    const addChildBtn = screen.getByTestId('collect-add-child-button');
    fireEvent.click(addChildBtn);
    fireEvent.click(addChildBtn);

    const child1Name = screen.getByLabelText('Child #1 Full Name');
    const child2Name = screen.getByLabelText('Child #2 Full Name');
    const child2Dietary = screen.getByLabelText('Child #2 Standing Allergies (Optional)');

    fireEvent.change(child2Name, { target: { value: 'Maya Doe' } });
    fireEvent.change(child2Dietary, { target: { value: 'No <peanuts>' } });

    fireEvent.submit(screen.getByRole('button', { name: /Submit Address/i }).closest('form')!);

    expect(await screen.findByText(/Please enter your partner or spouse’s full name/i)).toBeInTheDocument();
    expect(screen.getByText('Invalid email address.')).toBeInTheDocument();
    expect(screen.getByText('Please enter a full name for Child #1, or remove the row.')).toBeInTheDocument();
    expect(
      screen.getByText('Dietary notes cannot contain HTML brackets or control characters.')
    ).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(partnerName).toHaveAttribute('aria-invalid', 'true');
    expect(child1Name).toHaveAttribute('aria-invalid', 'true');
    expect(child2Dietary).toHaveAttribute('aria-invalid', 'true');
    // Partner Full Name is first invalid control in DOM order
    expect(document.activeElement).toBe(partnerName);

    // Removing Child #1 deletes children.0.fullName error and shifts children.1.dietaryNotes -> children.0.dietaryNotes
    fireEvent.click(screen.getByRole('button', { name: 'Remove Child #1' }));
    expect(
      screen.queryByText('Please enter a full name for Child #1, or remove the row.')
    ).not.toBeInTheDocument();
    const shiftedChild1Dietary = screen.getByLabelText('Child #1 Standing Allergies (Optional)');
    expect(shiftedChild1Dietary).toHaveAttribute('aria-invalid', 'true');
    expect(
      screen.getByText('Dietary notes cannot contain HTML brackets or control characters.')
    ).toBeInTheDocument();

    // Editing shifted Child #1 dietary clears its error
    fireEvent.change(shiftedChild1Dietary, { target: { value: 'No peanuts' } });
    expect(shiftedChild1Dietary).toHaveAttribute('aria-invalid', 'false');
    expect(
      screen.queryByText('Dietary notes cannot contain HTML brackets or control characters.')
    ).not.toBeInTheDocument();
  });

  test('maps HTTP 400 nested server details for partner, children, and children._errors array-level error', async () => {
    globalFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({
        success: false,
        error: 'Validation failed',
        details: {
          _errors: [],
          partner: {
            _errors: [],
            email: { _errors: ['Partner email is already registered.'] },
          },
          children: {
            _errors: ['Maximum of 15 children per submission.'],
            '0': {
              _errors: [],
              fullName: { _errors: ['Child name could not be verified.'] },
            },
          },
        },
      }),
    });

    render(<GuestAddressCollectPage />);

    fireEvent.change(screen.getByLabelText(/^Full Name/i), { target: { value: 'Jane Doe' } });
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '123 Main St' } });
    fireEvent.change(screen.getByLabelText(/^City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });

    fireEvent.click(screen.getByTestId('collect-add-partner-button'));
    fireEvent.change(screen.getByLabelText(/Partner Full Name/i), { target: { value: 'Alex Doe' } });
    const partnerEmail = screen.getByLabelText(/Partner Email/i);
    fireEvent.change(partnerEmail, { target: { value: 'alex@example.com' } });

    fireEvent.click(screen.getByTestId('collect-add-child-button'));
    const child1Name = screen.getByLabelText('Child #1 Full Name');
    fireEvent.change(child1Name, { target: { value: 'Leo Doe' } });

    fireEvent.submit(screen.getByRole('button', { name: /Submit Address/i }).closest('form')!);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('id', 'address-collect-error');
    expect(alert).toHaveTextContent('Maximum of 15 children per submission.');

    expect(partnerEmail).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Partner email is already registered.')).toBeInTheDocument();
    expect(child1Name).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Child name could not be verified.')).toBeInTheDocument();
    expect(document.activeElement).toBe(partnerEmail);
  });

  test('focuses top-level invalid input before nested invalid inputs in DOM order when both fail', async () => {
    render(<GuestAddressCollectPage />);

    const guestNameInput = screen.getByLabelText(/^Full Name/i);
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), { target: { value: '123 Main St' } });
    fireEvent.change(screen.getByLabelText(/^City/i), { target: { value: 'Denver' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CO' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '80202' } });

    fireEvent.click(screen.getByTestId('collect-add-partner-button'));
    fireEvent.change(screen.getByLabelText(/Partner Full Name/i), { target: { value: 'Alex Doe' } });
    const partnerEmail = screen.getByLabelText(/Partner Email/i);
    fireEvent.change(partnerEmail, { target: { value: 'bad-email' } });

    fireEvent.submit(screen.getByRole('button', { name: /Submit Address/i }).closest('form')!);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Please correct the highlighted fields before submitting.'
    );
    expect(guestNameInput).toHaveAttribute('aria-invalid', 'true');
    expect(partnerEmail).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(guestNameInput);
  });

  test('persists draft in sessionStorage without honeypot, registers beforeunload guard when dirty, and clears draft on submit success and reset', async () => {
    const addEventSpy = jest.spyOn(window, 'addEventListener');
    const { unmount } = render(<GuestAddressCollectPage />);

    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Eleanor Vance' } });
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), {
      target: { value: '123 Main Street' },
    });
    fireEvent.change(screen.getByLabelText(/City/i), { target: { value: 'San Francisco' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CA' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '94102' } });
    fireEvent.click(screen.getByTestId('collect-add-partner-button'));
    fireEvent.change(screen.getByLabelText(/Partner Full Name/i), {
      target: { value: 'Arthur Vance' },
    });
    fireEvent.click(screen.getByTestId('collect-add-child-button'));
    fireEvent.change(screen.getByLabelText(/Child #1 Full Name/i), {
      target: { value: 'Clara Vance' },
    });

    // Populate honeypot and confirm it is never persisted to sessionStorage
    const honeypotInput = document.getElementById('website') as HTMLInputElement;
    fireEvent.change(honeypotInput, { target: { value: 'https://bot.invalid' } });

    await waitFor(() => {
      const raw = window.sessionStorage.getItem('wedding_public_address_collect_draft_v1');
      expect(raw).toBeTruthy();
      expect(raw).not.toContain('bot.invalid');
      expect(raw).not.toContain('"website"');
    });

    expect(
      addEventSpy.mock.calls.some(([eventName]) => eventName === 'beforeunload')
    ).toBe(true);

    // Unmount and remount to simulate accidental reload
    unmount();
    render(<GuestAddressCollectPage />);

    await waitFor(() => {
      expect(screen.getByLabelText(/^Full Name/i)).toHaveValue('Eleanor Vance');
      expect(screen.getByLabelText(/Street Address Line 1/i)).toHaveValue('123 Main Street');
      expect(screen.getByLabelText(/Partner Full Name/i)).toHaveValue('Arthur Vance');
      expect(screen.getByLabelText(/Child #1 Full Name/i)).toHaveValue('Clara Vance');
    });
    expect((document.getElementById('website') as HTMLInputElement).value).toBe('');

    // Submit succeeds and clears stored draft
    globalFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    });
    fireEvent.click(screen.getByRole('button', { name: /Submit Address/i }));

    expect(await screen.findByText('Address Received!')).toBeInTheDocument();
    expect(window.sessionStorage.getItem('wedding_public_address_collect_draft_v1')).toBeNull();

    // Resetting also keeps sessionStorage clear
    fireEvent.click(screen.getByRole('button', { name: /Submit Another Address/i }));
    expect(await screen.findByLabelText(/Full Name/i)).toHaveValue('');
    expect(window.sessionStorage.getItem('wedding_public_address_collect_draft_v1')).toBeNull();
    addEventSpy.mockRestore();
  });

  test('renders plain recovery message and working inline retry button on non-JSON 502 HTML response without exposing SyntaxError', async () => {
    let attempts = 0;
    globalFetch.mockImplementation(async () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: false,
          status: 502,
          json: async () => {
            throw new SyntaxError('Unexpected token < in JSON at position 0');
          },
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      };
    });

    const { container } = render(<GuestAddressCollectPage />);

    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Eleanor Vance' } });
    fireEvent.change(screen.getByLabelText(/Street Address Line 1/i), {
      target: { value: '123 Main Street' },
    });
    fireEvent.change(screen.getByLabelText(/City/i), { target: { value: 'San Francisco' } });
    fireEvent.change(screen.getByLabelText(/State \/ Province/i), { target: { value: 'CA' } });
    fireEvent.change(screen.getByLabelText(/ZIP \/ Postal Code/i), { target: { value: '94102' } });

    fireEvent.click(screen.getByRole('button', { name: /Submit Address/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('id', 'address-collect-error');
    expect(alert.textContent).not.toMatch(/SyntaxError|Unexpected token/i);
    expect(alert).toHaveTextContent(/temporary server issue/i);

    const retryBtn = screen.getByRole('button', { name: /Retry Submission/i });
    expect(alert).toContainElement(retryBtn);
    await waitFor(() => {
      expect(document.activeElement).toBe(retryBtn);
    });
    expect(screen.getByLabelText(/Full Name/i)).toHaveValue('Eleanor Vance');
    expect(await axe(container)).toHaveNoViolations();

    // Clicking retry succeeds with preserved inputs
    fireEvent.click(retryBtn);
    expect(await screen.findByText('Address Received!')).toBeInTheDocument();
    expect(attempts).toBe(2);
  });
});
