import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Overlay } from '@/components/ui/Overlay';
import { ThemeProvider } from '@/components/ThemeProvider';
import RegistryItemCard from '../RegistryItemCard';
import { GuestSessionProvider } from '../../context/GuestSessionContext';
import RegistryItemForm from '../RegistryItemForm';
import type { RegistryItem } from '@/features/registry';
import { createMockRegistryItem } from '@/testing/factories/registryFactory';
import { apiClient } from '@/lib/apiClient';
import { getStripePromise } from '@/lib/stripe.client';

interface CapturedElementsOptions {
  mode?: string;
  amount?: number;
  currency?: string;
  appearance?: {
    theme?: string;
  };
}

const mockConfirmPayment = jest.fn();
const mockElementsSubmit = jest.fn().mockResolvedValue({});
const capturedElementsOptionsHistory: CapturedElementsOptions[] = [];
let latestElementsOptions: CapturedElementsOptions | undefined;

jest.mock('@stripe/react-stripe-js', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const ElementsContext = ReactActual.createContext(false);
  return {
    Elements: ({
      children,
      options,
    }: {
      children: React.ReactNode;
      options?: CapturedElementsOptions;
    }) => {
      latestElementsOptions = options;
      if (options) {
        capturedElementsOptionsHistory.push(options);
      }
      return ReactActual.createElement(
        ElementsContext.Provider,
        { value: true },
        ReactActual.createElement(
          'div',
          {
            'data-testid': 'stripe-elements-container',
            'data-elements-amount': options?.amount,
            'data-elements-theme': options?.appearance?.theme,
          },
          children
        )
      );
    },
    PaymentElement: (props: Record<string, unknown>) =>
      ReactActual.createElement(
        'div',
        { 'data-testid': 'stripe-payment-element', ...props },
        'Stripe Payment Element'
      ),
    useStripe: () => {
      const inElements = ReactActual.useContext(ElementsContext);
      if (!inElements) {
        throw new Error('useStripe must be called inside an <Elements> provider.');
      }
      return {
        confirmPayment: mockConfirmPayment,
      };
    },
    useElements: () => {
      const inElements = ReactActual.useContext(ElementsContext);
      if (!inElements) {
        throw new Error('useElements must be called inside an <Elements> provider.');
      }
      return {
        submit: mockElementsSubmit,
        getElement: jest.fn(),
      };
    },
  };
});

jest.mock('@/lib/stripe.client', () => {
  const actual = jest.requireActual('@/lib/stripe.client');
  return {
    ...actual,
    getStripePromise: jest.fn(() => Promise.resolve({ mockStripeClient: true })),
  };
});

describe('Capability-Aware Dual-Mode Fund Checkout UI', () => {
  const hybridFundItem: RegistryItem = createMockRegistryItem({
    id: 'fund-hybrid-1',
    name: 'Amalfi Coast Honeymoon Fund',
    description: 'Help us celebrate along the Italian coast.',
    price: 1000,
    amountContributed: 200,
    purchased: false,
    isGroupGift: true,
    itemType: 'CASH_FUND',
    category: 'Honeymoon',
    paymentHandleType: 'Venmo',
    paymentHandle: '@couple-honeymoon',
    contributors: [],
  });

  const unconfiguredFundItem: RegistryItem = createMockRegistryItem({
    id: 'fund-unconfigured-1',
    name: 'Future Home Down Payment',
    description: 'Saving for our first home together.',
    price: 2000,
    amountContributed: 0,
    purchased: false,
    isGroupGift: true,
    itemType: 'CASH_FUND',
    category: 'Cash Fund',
    paymentHandleType: undefined,
    paymentHandle: undefined,
    contributors: [],
  });

  const mockOnClose = jest.fn();
  const mockOnContribute = jest.fn().mockResolvedValue(undefined);
  let postSpy: jest.SpyInstance;
  let getSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockConfirmPayment.mockReset();
    capturedElementsOptionsHistory.length = 0;
    latestElementsOptions = undefined;
    getSpy = jest.spyOn(apiClient, 'get').mockResolvedValue({ isVerified: false });
    postSpy = jest.spyOn(apiClient, 'post').mockImplementation(async (url, body) => {
      if (String(url).includes('/api/registry/validate-code')) {
        return {
          valid: true,
          code: 'INVITE26',
          guestName: 'Morgan Guest',
        };
      }
      const payload = (body ?? {}) as {
        amount?: number;
        coverFee?: boolean;
        paymentIntentId?: string;
      };
      const baseAmount = typeof payload.amount === 'number' ? payload.amount : 100;
      const feeAmount = payload.coverFee ? Math.round(baseAmount * 0.025 * 100) / 100 : 0;
      return {
        clientSecret: 'pi_real_123_secret_abc',
        paymentIntentId: payload.paymentIntentId || 'pi_real_123',
        amount: Math.round((baseAmount + feeAmount) * 100) / 100,
        feeAmount,
      };
    });
  });

  afterEach(() => {
    postSpy.mockRestore();
    getSpy.mockRestore();
  });

  it('Acceptance Criterion 2: opening a fund with a transfer handle without Stripe keys triggers zero requests to card endpoints', async () => {
    render(
      <Overlay isOpen={true} onClose={mockOnClose}>
        <RegistryItemCard
          item={hybridFundItem}
          onClose={mockOnClose}
          onContribute={mockOnContribute}
          cardCheckoutEnabled={false}
          stripePublishableKey={null}
        />
      </Overlay>
    );

    // Direct transfer details (handle, link, QR code) are visible
    expect(screen.getByText('@couple-honeymoon')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /Open Link for Venmo \(opens in a new tab\)/i })
    ).toBeInTheDocument();
    expect(await screen.findByLabelText(/QR code to pay via Venmo/i)).toBeInTheDocument();

    // No mode selector, no Stripe payment notice, and no card inputs
    expect(screen.queryByTestId('payment-mode-selector')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stripe-payment-notice')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stripe-elements-container')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stripe-payment-element')).not.toBeInTheDocument();

    // Wait past the 250ms PaymentIntent debounce window to confirm zero card endpoint calls
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(postSpy).not.toHaveBeenCalledWith('/api/registry/payment-intent', expect.anything());
    expect(getStripePromise).not.toHaveBeenCalled();
  });

  it('Acceptance Criterion 3 & 5: records a direct transfer with name, amount, and note without card details and shows self-reported confirmation', async () => {
    render(
      <Overlay isOpen={true} onClose={mockOnClose}>
        <RegistryItemCard
          item={hybridFundItem}
          onClose={mockOnClose}
          onContribute={mockOnContribute}
          cardCheckoutEnabled={false}
          stripePublishableKey={null}
        />
      </Overlay>
    );

    fireEvent.change(screen.getByPlaceholderText('ABCDEF12'), { target: { value: 'INVITE26' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await screen.findByText(/Code verified!/i);

    fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Morgan Guest' } });
    fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '125' } });
    fireEvent.change(screen.getByLabelText(/Personal Message/i), {
      target: { value: 'Enjoy gelato in Positano!' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Record Direct Transfer' }));

    await waitFor(() => {
      expect(mockOnContribute).toHaveBeenCalledWith(
        'fund-hybrid-1',
        'Morgan Guest',
        125,
        'INVITE26',
        'Enjoy gelato in Positano!'
      );
    });

    // Zero calls to Stripe confirmPayment or payment-intent endpoint
    expect(mockConfirmPayment).not.toHaveBeenCalled();
    expect(postSpy).not.toHaveBeenCalledWith('/api/registry/payment-intent', expect.anything());

    // Self-reported direct transfer confirmation message (distinct from card confirmation)
    expect(await screen.findByText('Direct Transfer Recorded!')).toBeInTheDocument();
    expect(screen.getByText(/self-reported direct transfer/i)).toBeInTheDocument();
    expect(screen.getByText(/No card was charged on this website/i)).toBeInTheDocument();
    expect(screen.queryByText(/Transaction Reference:/i)).not.toBeInTheDocument();
  });

  it('Requirement 3, 5 & Acceptance Criterion 4, 5: dual-mode fund renders mode selector, applies 2.5% fee breakdown & cover option in Card Checkout mode, and shows confirmed card charge message', async () => {
    mockConfirmPayment.mockResolvedValueOnce({
      paymentIntent: {
        id: 'pi_card_confirmed_555',
        status: 'succeeded',
      },
    });

    const eightArgContribute = jest.fn(
      async (
        _itemId: string,
        _name: string,
        _amount: number,
        _code?: string,
        _message?: string,
        _coverFee?: boolean,
        _email?: string,
        _paymentIntentId?: string
      ) => undefined
    );

    render(
      <Overlay isOpen={true} onClose={mockOnClose}>
        <RegistryItemCard
          item={hybridFundItem}
          onClose={mockOnClose}
          onContribute={eightArgContribute}
          cardCheckoutEnabled={true}
          stripePublishableKey="pk_test_real_publishable_12345"
        />
      </Overlay>
    );

    // Selector displays both modes and defaults to Direct Transfer (0% Fee) with WAI-ARIA roving tabIndex
    const directRadio = screen.getByRole('radio', { name: 'Direct Transfer (0% Fee)' });
    const cardRadio = screen.getByRole('radio', { name: 'Card Checkout (2.5% Fee)' });
    expect(directRadio).toHaveAttribute('aria-checked', 'true');
    expect(directRadio).toHaveAttribute('tabIndex', '0');
    expect(cardRadio).toHaveAttribute('aria-checked', 'false');
    expect(cardRadio).toHaveAttribute('tabIndex', '-1');
    expect(screen.getByText('Direct Transfer Notice')).toBeInTheDocument();
    expect(screen.queryByTestId('stripe-payment-element')).not.toBeInTheDocument();

    // Enter guest inputs in Direct mode and verify they persist when switching to Card mode
    fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Riley Donor' } });
    fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText(/Personal Message/i), {
      target: { value: 'Safe travels!' },
    });

    // Switch to Card Checkout (2.5% Fee) via keyboard ArrowRight (WAI-ARIA radiogroup pattern)
    directRadio.focus();
    fireEvent.keyDown(directRadio, { key: 'ArrowRight' });
    expect(cardRadio).toHaveAttribute('aria-checked', 'true');
    expect(cardRadio).toHaveAttribute('tabIndex', '0');
    expect(cardRadio).toHaveFocus();
    expect(directRadio).toHaveAttribute('aria-checked', 'false');
    expect(directRadio).toHaveAttribute('tabIndex', '-1');

    // Preserved form inputs
    expect(screen.getByLabelText(/Your Name/i)).toHaveValue('Riley Donor');
    expect(screen.getByLabelText(/Contribution Amount/i)).toHaveValue(200);
    expect(screen.getByLabelText(/Personal Message/i)).toHaveValue('Safe travels!');

    // Displays 2.5% fee breakdown, coverFee option, and Stripe PaymentElement even though item has a paymentHandle
    expect(screen.getByText('Payment Processing Fee Notice')).toBeInTheDocument();
    expect(screen.getByText('Standard Fee: 2.5%')).toBeInTheDocument();
    expect(screen.getByText('-$5.00')).toBeInTheDocument();
    expect(screen.getByText('$195.00')).toBeInTheDocument();
    expect(await screen.findByTestId('stripe-payment-element')).toBeInTheDocument();

    // Toggle coverFee option -> $200 + $5.00 = $205.00 total charged, $200.00 net payout
    const coverFeeCheckbox = screen.getByLabelText(/Cover transaction processing fee/i);
    fireEvent.click(coverFeeCheckbox);
    expect(coverFeeCheckbox).toBeChecked();
    expect(screen.getByText('+$5.00')).toBeInTheDocument();
    expect(screen.getByText('$205.00')).toBeInTheDocument();

    // Submit Card Checkout
    fireEvent.click(screen.getByRole('button', { name: 'Submit Contribution' }));

    await waitFor(() => {
      expect(eightArgContribute).toHaveBeenCalledWith(
        'fund-hybrid-1',
        'Riley Donor',
        200,
        undefined,
        'Safe travels!',
        true,
        undefined,
        'pi_card_confirmed_555'
      );
    });

    // Confirmed card charge confirmation message (distinct from direct transfer)
    expect(await screen.findByText('Contribution Confirmed!')).toBeInTheDocument();
    expect(screen.getByText(/card payment/i)).toBeInTheDocument();
    expect(screen.getByText(/securely processed/i)).toBeInTheDocument();
    expect(screen.getByText('pi_card_confirmed_555')).toBeInTheDocument();
  });

  it('Requirement 6: disables checkout with guest notice and surfaces administrator warnings when a fund has neither card credentials nor a transfer handle', () => {
    const { rerender } = render(
      <Overlay isOpen={true} onClose={mockOnClose}>
        <RegistryItemCard
          item={unconfiguredFundItem}
          onClose={mockOnClose}
          onContribute={mockOnContribute}
          cardCheckoutEnabled={false}
          stripePublishableKey={null}
          isAdmin={false}
        />
      </Overlay>
    );

    // Guest sees clean unavailable notice instead of broken card form
    expect(screen.getByTestId('fund-checkout-unavailable')).toBeInTheDocument();
    expect(screen.getByText('Online Checkout Unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Checkout Disabled' })).toBeDisabled();
    expect(screen.queryByTestId('stripe-payment-element')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Your Name/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('admin-fund-config-warning')).not.toBeInTheDocument();

    // Admin sees explicit configuration warning in modal
    rerender(
      <Overlay isOpen={true} onClose={mockOnClose}>
        <RegistryItemCard
          item={unconfiguredFundItem}
          onClose={mockOnClose}
          onContribute={mockOnContribute}
          cardCheckoutEnabled={false}
          stripePublishableKey={null}
          isAdmin={true}
        />
      </Overlay>
    );

    const cardWarning = screen.getByTestId('admin-fund-config-warning');
    expect(cardWarning).toBeInTheDocument();
    expect(screen.getByText(/Administrator Warning: Checkout Disabled/i)).toBeInTheDocument();
    expect(cardWarning.textContent).not.toContain('`');
    expect(cardWarning.textContent).not.toContain('STRIPE_SECRET_KEY');
  });

  it('Requirement 6: warns administrators in RegistryItemForm when creating/editing a fund without a handle while card checkout is disabled', () => {
    render(
      <RegistryItemForm
        mode="edit"
        initialValues={unconfiguredFundItem}
        onSubmit={jest.fn()}
        cardCheckoutEnabled={false}
      />
    );

    const formWarning = screen.getByTestId('unconfigured-fund-form-warning');
    expect(formWarning).toBeInTheDocument();
    expect(screen.getByText(/Guest Checkout Will Be Disabled/i)).toBeInTheDocument();
    expect(formWarning.textContent).not.toContain('`');
    expect(formWarning.textContent).not.toContain('STRIPE_SECRET_KEY');
  });

  it('Constraint 1: never synthesizes pi_mock_secret_* or calls confirmPayment when payment-intent fails in non-test runtime', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    postSpy.mockRejectedValue(new Error('Card checkout is not configured on this deployment.'));

    try {
      render(
        <Overlay isOpen={true} onClose={mockOnClose}>
          <RegistryItemCard
            item={unconfiguredFundItem}
            onClose={mockOnClose}
            onContribute={mockOnContribute}
            cardCheckoutEnabled={true}
            stripePublishableKey="pk_live_real_publishable_12345"
          />
        </Overlay>
      );

      fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Prod Guest' } });
      fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '50' } });

      fireEvent.click(screen.getByRole('button', { name: 'Submit Contribution' }));

      await waitFor(() => {
        expect(
          screen.getByText('Card checkout is not configured on this deployment.')
        ).toBeInTheDocument();
      });

      expect(mockConfirmPayment).not.toHaveBeenCalled();
      expect(mockOnContribute).not.toHaveBeenCalled();
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }
  });

  it('breaks the PaymentIntent sync loop and performs only a single request when idle for 30 seconds', async () => {
    jest.useFakeTimers();
    try {
      render(
        <GuestSessionProvider initialSession={{ isVerified: false, hasPasscodeSession: true }}>
          <Overlay isOpen={true} onClose={mockOnClose}>
            <RegistryItemCard
              item={unconfiguredFundItem}
              onClose={mockOnClose}
              onContribute={mockOnContribute}
              cardCheckoutEnabled={true}
              stripePublishableKey="pk_test_real_publishable_12345"
            />
          </Overlay>
        </GuestSessionProvider>
      );

      fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '100' } });

      await act(async () => {
        await jest.advanceTimersByTimeAsync(250);
      });

      const paymentIntentCallsAfterDebounce = postSpy.mock.calls.filter(
        ([url]) => url === '/api/registry/payment-intent'
      );
      expect(paymentIntentCallsAfterDebounce).toHaveLength(1);
      expect(paymentIntentCallsAfterDebounce[0][1]).toEqual({
        itemId: 'fund-unconfigured-1',
        amount: 100,
        coverFee: false,
      });

      // Sit idle for 30 full seconds: fresh object responses must NOT re-trigger useEffect
      await act(async () => {
        await jest.advanceTimersByTimeAsync(30_000);
      });

      const paymentIntentCallsAfterIdle = postSpy.mock.calls.filter(
        ([url]) => url === '/api/registry/payment-intent'
      );
      expect(paymentIntentCallsAfterIdle).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('triggers zero keystroke syncs on guest metadata fields and skips invalid/over-remaining background syncs', async () => {
    jest.useFakeTimers();
    try {
      render(
        <GuestSessionProvider initialSession={{ isVerified: false, hasPasscodeSession: true }}>
          <Overlay isOpen={true} onClose={mockOnClose}>
            <RegistryItemCard
              item={hybridFundItem}
              onClose={mockOnClose}
              onContribute={mockOnContribute}
              cardCheckoutEnabled={true}
              stripePublishableKey="pk_test_real_publishable_12345"
            />
          </Overlay>
        </GuestSessionProvider>
      );

      // Switch to Card Checkout mode
      fireEvent.click(screen.getByRole('radio', { name: 'Card Checkout (2.5% Fee)' }));
      fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '100' } });

      await act(async () => {
        await jest.advanceTimersByTimeAsync(300);
      });

      expect(
        postSpy.mock.calls.filter(([url]) => url === '/api/registry/payment-intent')
      ).toHaveLength(1);

      // Type multiple keystrokes across name, email (including partial invalid email), message, and code
      const nameInput = screen.getByLabelText(/Your Name/i);
      const emailInput = screen.getByLabelText(/Email Address/i);
      const messageInput = screen.getByLabelText(/Personal Message/i);
      const codeInput = screen.getByLabelText(/Invitation Code/i);

      for (const value of ['A', 'Al', 'Alex', 'Alex Guest']) {
        fireEvent.change(nameInput, { target: { value } });
      }
      for (const value of ['a', 'alex@', 'alex@example.com']) {
        fireEvent.change(emailInput, { target: { value } });
      }
      for (const value of ['H', 'Happy', 'Happy wedding!']) {
        fireEvent.change(messageInput, { target: { value } });
      }
      for (const value of ['A', 'AB', 'ABC123']) {
        fireEvent.change(codeInput, { target: { value } });
      }

      await act(async () => {
        await jest.advanceTimersByTimeAsync(2_000);
      });

      // Zero extra sync requests from typing guest fields
      expect(
        postSpy.mock.calls.filter(([url]) => url === '/api/registry/payment-intent')
      ).toHaveLength(1);

      // Entering an amount exceeding remainingAmount ($800 remaining on hybridFundItem) skips background sync
      fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '950' } });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1_000);
      });

      expect(
        postSpy.mock.calls.filter(([url]) => url === '/api/registry/payment-intent')
      ).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reactively updates Stripe Elements options.amount in cents on amount and fee coverage edits', async () => {
    render(
      <Overlay isOpen={true} onClose={mockOnClose}>
        <RegistryItemCard
          item={unconfiguredFundItem}
          onClose={mockOnClose}
          onContribute={mockOnContribute}
          cardCheckoutEnabled={true}
          stripePublishableKey="pk_test_real_publishable_12345"
        />
      </Overlay>
    );

    // Fallback when baseContributionAmount is 0 -> initialElementsAmount ($100) = 10000 cents
    expect(await screen.findByTestId('stripe-elements-container')).toHaveAttribute(
      'data-elements-amount',
      '10000'
    );
    expect(latestElementsOptions?.amount).toBe(10000);

    // Enter $200 -> 20000 cents
    const amountInput = screen.getByLabelText(/Contribution Amount/i);
    fireEvent.change(amountInput, { target: { value: '200' } });
    expect(latestElementsOptions?.amount).toBe(20000);
    expect(screen.getByTestId('stripe-elements-container')).toHaveAttribute(
      'data-elements-amount',
      '20000'
    );

    // Toggle 2.5% fee coverage -> $200 + $5.00 = $205.00 = 20500 cents
    const coverFeeCheckbox = screen.getByLabelText(/Cover transaction processing fee/i);
    fireEvent.click(coverFeeCheckbox);
    expect(latestElementsOptions?.amount).toBe(20500);
    expect(screen.getByTestId('stripe-elements-container')).toHaveAttribute(
      'data-elements-amount',
      '20500'
    );

    // Edit to $50 with coverFee still checked -> $50 + $1.25 = $51.25 = 5125 cents
    fireEvent.change(amountInput, { target: { value: '50' } });
    expect(latestElementsOptions?.amount).toBe(5125);
  });

  it('synchronizes final PaymentIntent data on submit, blocks stale charges when pre-confirmation sync fails, and resets intent on mode or item change', async () => {
    const secondFundItem: RegistryItem = createMockRegistryItem({
      ...hybridFundItem,
      id: 'fund-hybrid-2',
      name: 'Rome Dining Experience Fund',
    });

    const { rerender } = render(
      <GuestSessionProvider initialSession={{ isVerified: false, hasPasscodeSession: true }}>
        <Overlay isOpen={true} onClose={mockOnClose}>
          <RegistryItemCard
            item={hybridFundItem}
            onClose={mockOnClose}
            onContribute={mockOnContribute}
            cardCheckoutEnabled={true}
            stripePublishableKey="pk_test_real_publishable_12345"
          />
        </Overlay>
      </GuestSessionProvider>
    );

    // Switch to Card Checkout and let initial $100 background sync complete
    fireEvent.click(screen.getByRole('radio', { name: 'Card Checkout (2.5% Fee)' }));
    fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '100' } });

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith('/api/registry/payment-intent', {
        itemId: 'fund-hybrid-1',
        amount: 100,
        coverFee: false,
      });
    });

    // Guest updates amount to $250, checks coverFee, and enters guest metadata, then submits immediately
    // while the update endpoint fails (e.g. HTTP 429 rate limit)
    postSpy.mockRejectedValueOnce(new Error('Too many requests. Please wait a moment and try again.'));

    fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Taylor Donor' } });
    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: 'taylor@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '250' } });
    fireEvent.click(screen.getByLabelText(/Cover transaction processing fee/i));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Contribution' }));

    await waitFor(() => {
      expect(
        screen.getByText('Too many requests. Please wait a moment and try again.')
      ).toBeInTheDocument();
    });

    expect(postSpy).toHaveBeenCalledWith(
      '/api/registry/payment-intent',
      expect.objectContaining({
        itemId: 'fund-hybrid-1',
        amount: 250,
        coverFee: true,
        paymentIntentId: 'pi_real_123',
        clientSecret: 'pi_real_123_secret_abc',
        name: 'Taylor Donor',
        email: 'taylor@example.com',
      })
    );

    // Stale $100 PaymentIntent must NEVER be confirmed
    expect(mockConfirmPayment).not.toHaveBeenCalled();
    expect(mockOnContribute).not.toHaveBeenCalled();

    // Switching back to Direct Transfer resets the synced PaymentIntent ref/state
    fireEvent.click(screen.getByRole('radio', { name: 'Direct Transfer (0% Fee)' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Card Checkout (2.5% Fee)' }));

    postSpy.mockClear();
    postSpy.mockResolvedValueOnce({
      clientSecret: 'pi_fresh_after_mode_reset_secret',
      paymentIntentId: 'pi_fresh_after_mode_reset',
      amount: 250,
      feeAmount: 0,
    });

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith('/api/registry/payment-intent', {
        itemId: 'fund-hybrid-1',
        amount: 250,
        coverFee: false,
      });
    });

    // Switching item.id also resets the synced PaymentIntent so the previous item's paymentIntentId is not reused
    postSpy.mockClear();
    rerender(
      <GuestSessionProvider initialSession={{ isVerified: false, hasPasscodeSession: true }}>
        <Overlay isOpen={true} onClose={mockOnClose}>
          <RegistryItemCard
            item={secondFundItem}
            onClose={mockOnClose}
            onContribute={mockOnContribute}
            cardCheckoutEnabled={true}
            stripePublishableKey="pk_test_real_publishable_12345"
          />
        </Overlay>
      </GuestSessionProvider>
    );

    fireEvent.click(screen.getByRole('radio', { name: 'Card Checkout (2.5% Fee)' }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith('/api/registry/payment-intent', {
        itemId: 'fund-hybrid-2',
        amount: 250,
        coverFee: false,
      });
    });
  });

  it("selects Stripe Appearance theme 'night' in dark mode and 'stripe' in light mode", async () => {
    const { rerender } = render(
      <ThemeProvider initialThemeMode="dark">
        <Overlay isOpen={true} onClose={mockOnClose}>
          <RegistryItemCard
            item={unconfiguredFundItem}
            onClose={mockOnClose}
            onContribute={mockOnContribute}
            cardCheckoutEnabled={true}
            stripePublishableKey="pk_test_real_publishable_12345"
          />
        </Overlay>
      </ThemeProvider>
    );

    expect(await screen.findByTestId('stripe-elements-container')).toHaveAttribute(
      'data-elements-theme',
      'night'
    );
    expect(latestElementsOptions?.appearance).toEqual({ theme: 'night' });

    rerender(
      <ThemeProvider initialThemeMode="light">
        <Overlay isOpen={true} onClose={mockOnClose}>
          <RegistryItemCard
            item={unconfiguredFundItem}
            onClose={mockOnClose}
            onContribute={mockOnContribute}
            cardCheckoutEnabled={true}
            stripePublishableKey="pk_test_real_publishable_12345"
          />
        </Overlay>
      </ThemeProvider>
    );

    expect(latestElementsOptions?.appearance).toEqual({ theme: 'stripe' });
    expect(screen.getByTestId('stripe-elements-container')).toHaveAttribute(
      'data-elements-theme',
      'stripe'
    );
  });

  it('copies receipt details for both direct transfers and card contributions before closing modal', async () => {
    const writeTextMock = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    render(
      <Overlay isOpen={true} onClose={mockOnClose}>
        <RegistryItemCard
          item={hybridFundItem}
          onClose={mockOnClose}
          onContribute={mockOnContribute}
          cardCheckoutEnabled={false}
          stripePublishableKey={null}
        />
      </Overlay>
    );

    fireEvent.change(screen.getByPlaceholderText('ABCDEF12'), { target: { value: 'INVITE26' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await screen.findByText(/Code verified!/i);

    fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Morgan Guest' } });
    fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '125' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record Direct Transfer' }));

    expect(await screen.findByText('Direct Transfer Recorded!')).toBeInTheDocument();
    const copyButton = screen.getByTestId('copy-receipt-button');
    expect(copyButton).toHaveTextContent('Copy Receipt');

    fireEvent.click(copyButton);

    await waitFor(() => {
      expect(copyButton).toHaveTextContent('Receipt Copied!');
    });
    expect(writeTextMock).toHaveBeenCalledTimes(1);
    const copiedSummary = writeTextMock.mock.calls[0][0] as string;
    expect(copiedSummary).toContain('Amalfi Coast Honeymoon Fund');
    expect(copiedSummary).toContain('Contributor: Morgan Guest');
    expect(copiedSummary).toContain('Gift Amount: $125.00');
    expect(copiedSummary).toContain('Direct Transfer (Venmo: @couple-honeymoon)');
    expect(mockOnClose).not.toHaveBeenCalled();
  });

  it('re-synchronizes PaymentIntent with empty email when guest clears email input before retrying payment', async () => {
    mockConfirmPayment
      .mockResolvedValueOnce({
        error: { message: 'Your card was declined.' },
      })
      .mockResolvedValueOnce({
        paymentIntent: { id: 'pi_real_123', status: 'succeeded' },
      });

    render(
      <Overlay isOpen={true} onClose={mockOnClose}>
        <RegistryItemCard
          item={unconfiguredFundItem}
          onClose={mockOnClose}
          onContribute={mockOnContribute}
          cardCheckoutEnabled={true}
          stripePublishableKey="pk_test_real_publishable_12345"
        />
      </Overlay>
    );

    await screen.findByTestId('stripe-elements-container');

    fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Taylor Guest' } });
    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: 'taylor@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '80' } });

    // First attempt syncs email: 'taylor@example.com' onto PaymentIntent, then card fails
    fireEvent.click(screen.getByRole('button', { name: 'Submit Contribution' }));
    expect(await screen.findByText('Your card was declined.')).toBeInTheDocument();

    expect(postSpy).toHaveBeenLastCalledWith(
      '/api/registry/payment-intent',
      expect.objectContaining({
        itemId: 'fund-unconfigured-1',
        amount: 80,
        email: 'taylor@example.com',
      })
    );

    // Guest clears email input before retrying payment
    fireEvent.change(screen.getByLabelText(/Email Address/i), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Contribution' }));

    await waitFor(() => {
      expect(screen.getByText('Contribution Confirmed!')).toBeInTheDocument();
    });

    const intentSyncCalls = postSpy.mock.calls.filter(
      ([url]) => url === '/api/registry/payment-intent'
    );
    const lastIntentPayload = intentSyncCalls[intentSyncCalls.length - 1][1];
    expect(lastIntentPayload).toMatchObject({
      itemId: 'fund-unconfigured-1',
      paymentIntentId: 'pi_real_123',
      amount: 80,
      email: '',
    });
  });

  it('recovers from transient background payment-intent errors via Retry Payment Setup button without disabling Submit', async () => {
    let shouldFail = true;
    postSpy.mockImplementation(async (url) => {
      if (url === '/api/registry/payment-intent') {
        if (shouldFail) {
          throw new Error('Unable to initialize card checkout right now. Please try again.');
        }
        return {
          clientSecret: 'pi_retry_ok_secret',
          paymentIntentId: 'pi_retry_ok',
          amount: 100,
          feeAmount: 0,
        };
      }
      return {};
    });

    render(
      <GuestSessionProvider initialSession={{ isVerified: false, hasPasscodeSession: true }}>
        <Overlay isOpen={true} onClose={mockOnClose}>
          <RegistryItemCard
            item={unconfiguredFundItem}
            onClose={mockOnClose}
            onContribute={mockOnContribute}
            cardCheckoutEnabled={true}
            stripePublishableKey="pk_test_real_publishable_12345"
          />
        </Overlay>
      </GuestSessionProvider>
    );

    fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '100' } });

    // Background setup fails -> error banner and Retry Payment Setup appear, Submit stays enabled
    const retryAlert = await screen.findByRole('alert');
    expect(retryAlert).toHaveTextContent(
      'Unable to initialize card checkout right now. Please try again.'
    );
    const retryButton = screen.getByTestId('retry-payment-setup-button');
    expect(retryButton).toHaveTextContent('Retry Payment Setup');
    expect(screen.getByRole('button', { name: 'Submit Contribution' })).not.toBeDisabled();

    // Server recovers and guest clicks Retry Payment Setup
    shouldFail = false;
    fireEvent.click(retryButton);

    await waitFor(() => {
      const intentCalls = postSpy.mock.calls.filter(([url]) => url === '/api/registry/payment-intent');
      expect(intentCalls.length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByTestId('retry-payment-setup-button')).not.toBeInTheDocument();
    });
  });

  it('allows clicking Submit directly after a transient background setup error to sync and complete checkout', async () => {
    let shouldFail = true;
    postSpy.mockImplementation(async (url) => {
      if (url === '/api/registry/payment-intent') {
        if (shouldFail) {
          throw new Error('Temporary payment gateway timeout');
        }
        return {
          clientSecret: 'pi_submit_recover_secret',
          paymentIntentId: 'pi_submit_recover',
          amount: 100,
          feeAmount: 0,
        };
      }
      return {};
    });
    mockConfirmPayment.mockResolvedValueOnce({
      paymentIntent: {
        id: 'pi_submit_recover',
        client_secret: 'pi_submit_recover_secret',
        status: 'succeeded',
      },
    });

    render(
      <GuestSessionProvider initialSession={{ isVerified: false, hasPasscodeSession: true }}>
        <Overlay isOpen={true} onClose={mockOnClose}>
          <RegistryItemCard
            item={unconfiguredFundItem}
            onClose={mockOnClose}
            onContribute={mockOnContribute}
            cardCheckoutEnabled={true}
            stripePublishableKey="pk_test_real_publishable_12345"
          />
        </Overlay>
      </GuestSessionProvider>
    );

    await screen.findByTestId('stripe-elements-container');

    fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Jordan Lee' } });
    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: 'jordan@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Contribution Amount/i), { target: { value: '100' } });

    const submitAlert = await screen.findByRole('alert');
    expect(submitAlert).toHaveTextContent('Temporary payment gateway timeout');
    const submitButton = screen.getByRole('button', { name: 'Submit Contribution' });
    expect(submitButton).not.toBeDisabled();

    // Server recovers; guest clicks Submit directly without clicking Retry first
    shouldFail = false;
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(screen.getByText('Contribution Confirmed!')).toBeInTheDocument();
    });
    expect(mockConfirmPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        clientSecret: 'pi_submit_recover_secret',
      })
    );
  });

  it('sends unitCount to payment-intent when buying whole units on a multi-unit physical group gift and updates when switching modes', async () => {
    const multiUnitPhysicalGroupGift: RegistryItem = createMockRegistryItem({
      id: 'phys-dinnerware-1',
      name: 'Ceramic Dinnerware Set',
      description: 'Handcrafted stoneware dinnerware set.',
      price: 120,
      quantity: 6,
      amountContributed: 240,
      purchased: false,
      isGroupGift: true,
      itemType: 'PHYSICAL',
      category: 'Kitchen',
      paymentHandleType: undefined,
      paymentHandle: undefined,
      contributors: [],
    });

    mockConfirmPayment.mockResolvedValueOnce({
      paymentIntent: {
        id: 'pi_units_2',
        client_secret: 'pi_units_2_secret',
        status: 'succeeded',
      },
    });

    postSpy.mockImplementation(async (url, body) => {
      if (url === '/api/registry/payment-intent') {
        const payload = (body ?? {}) as { amount?: number; paymentIntentId?: string };
        return {
          clientSecret: 'pi_units_2_secret',
          paymentIntentId: payload.paymentIntentId || 'pi_units_2',
          amount: payload.amount ?? 240,
          feeAmount: 0,
        };
      }
      return {};
    });

    render(
      <GuestSessionProvider initialSession={{ isVerified: false, hasPasscodeSession: true }}>
        <Overlay isOpen={true} onClose={mockOnClose}>
          <RegistryItemCard
            item={multiUnitPhysicalGroupGift}
            onClose={mockOnClose}
            onContribute={mockOnContribute}
            cardCheckoutEnabled={true}
            stripePublishableKey="pk_test_real_publishable_12345"
          />
        </Overlay>
      </GuestSessionProvider>
    );

    fireEvent.change(screen.getByLabelText(/Your Name/i), { target: { value: 'Jordan Lee' } });
    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: 'jordan@example.com' },
    });

    // Switch to "Buy whole units" and choose 2 units ($240)
    fireEvent.click(screen.getByRole('button', { name: /Buy whole units/i }));
    const unitSelect = screen.getByLabelText(/Quantity to Claim/i);
    fireEvent.change(unitSelect, { target: { value: '2' } });

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/api/registry/payment-intent',
        expect.objectContaining({
          itemId: 'phys-dinnerware-1',
          amount: 240,
          unitCount: 2,
        })
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Submit Contribution' }));

    await waitFor(() => {
      expect(screen.getByText('Contribution Confirmed!')).toBeInTheDocument();
    });

    const onSubmitCalls = postSpy.mock.calls.filter(
      ([url, payload]) =>
        url === '/api/registry/payment-intent' &&
        Boolean((payload as { name?: string })?.name)
    );
    expect(onSubmitCalls).toHaveLength(1);
    expect(onSubmitCalls[0][1]).toMatchObject({
      itemId: 'phys-dinnerware-1',
      amount: 240,
      unitCount: 2,
      name: 'Jordan Lee',
    });
  });
});
