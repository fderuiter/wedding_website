import { useState } from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/server';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { Dialog } from '@/components/ui/Dialog';
import { checkAdminClient } from '@/core/auth/auth.client';
import { createMockMedia } from '@/testing/factories/mediaFactory';
import { createMockRegistryItem } from '@/testing/factories/registryFactory';
import { ClaimFulfillmentHub } from '../ClaimFulfillmentHub';
import RegistryItemCard from '../RegistryItemCard';
import RegistryPage from '../../pages/index';
import { GuestSessionProvider } from '../../context/GuestSessionContext';
import {
  readStoredSessionClaimHolds,
  recordStoredSessionClaimHold,
} from '../../lib/claimHubStorage';
import type { ClaimHubResponse } from '../../types';

jest.mock('next/dynamic', () => {
  const actualDynamic = jest.requireActual<{
    default: (
      loader: () => Promise<unknown>,
      options?: { ssr?: boolean; loading?: () => React.ReactNode }
    ) => React.ComponentType<Record<string, unknown>>;
  }>('next/dynamic');

  return {
    __esModule: true,
    default: (
      loader: () => Promise<unknown>,
      options?: { ssr?: boolean; loading?: () => React.ReactNode }
    ) => {
      const source = loader.toString();
      if (source.includes('RegistryItemCard')) {
        return RegistryItemCard;
      }
      if (source.includes('ClaimFulfillmentHub')) {
        return ClaimFulfillmentHub;
      }
      return actualDynamic.default(loader, options);
    },
  };
});

expect.extend(toHaveNoViolations);

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

jest.mock('@/core/auth/auth.client');
const mockedCheckAdminClient = checkAdminClient as jest.Mock;

const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

const mockMultiHoldResponse: ClaimHubResponse = {
  holds: [
    {
      contributorId: 'hold-espresso',
      status: 'RESERVED',
      amount: 599.95,
      createdAt: '2026-11-20T12:00:00.000Z',
      itemId: 'item-espresso',
      itemName: 'Breville Barista Express Espresso Machine',
      itemDescription: 'Stainless steel espresso maker',
      itemImageUrl: '/images/espresso.jpg',
      itemCategory: 'Kitchen',
      itemType: 'PHYSICAL',
      isGroupGift: false,
      vendorUrl: 'https://www.crateandbarrel.com/espresso',
      paymentHandle: null,
      paymentHandleType: null,
      retailerOrderNumber: null,
      carrier: null,
      trackingNumber: null,
      confirmToken: 'tok-confirm-espresso',
      cancelToken: 'tok-cancel-espresso',
    },
    {
      contributorId: 'hold-duvet',
      status: 'RESERVED',
      amount: 279,
      createdAt: '2026-11-20T12:05:00.000Z',
      itemId: 'item-duvet',
      itemName: 'Brooklinen Luxe Core Sheet Set (King)',
      itemDescription: 'Long-staple cotton sateen',
      itemImageUrl: '/images/sheets.jpg',
      itemCategory: 'Bedroom',
      itemType: 'PHYSICAL',
      isGroupGift: false,
      vendorUrl: 'https://www.brooklinen.com/sheets',
      paymentHandle: null,
      paymentHandleType: null,
      retailerOrderNumber: null,
      carrier: null,
      trackingNumber: null,
      confirmToken: 'tok-confirm-duvet',
      cancelToken: 'tok-cancel-duvet',
    },
  ],
  maxPendingReservations: 5,
  coupleNames: 'Elena & Julian',
  shippingAddress: {
    recipientName: 'Elena Vance & Julian Sterling',
    addressLine1: '742 Evergreen Terrace',
    addressLine2: 'Apt 4B',
    city: 'Seattle',
    state: 'WA',
    zip: '98101',
    country: 'United States',
    phone: '(206) 555-0148',
    deliveryNotes: 'Leave packages with concierge',
  },
  selectedContributorId: 'hold-espresso',
  selectedAction: 'confirm',
};

describe('ClaimFulfillmentHub, Access Tier Gates & Shipping Disclosure UI', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockedCheckAdminClient.mockResolvedValue(false);
  });

  it('switches between multiple reserved items in ClaimFulfillmentHub, copies shipping address, confirms tracking details, releases another hold, and passes axe', async () => {
    const writeTextMock = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const submittedPayloads: Array<Record<string, unknown>> = [];

    server.use(
      http.post('/api/registry/claim', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        if (body.action === 'preview') {
          return HttpResponse.json({
            success: true,
            data: mockMultiHoldResponse,
          });
        }
        submittedPayloads.push(body);
        const isCancel = String(body.token).includes('cancel');
        return HttpResponse.json({
          success: true,
          data: {
            action: isCancel ? 'cancel' : 'confirm',
            status: isCancel ? 'CANCELLED' : 'CONFIRMED',
            changed: true,
          },
        });
      })
    );

    const { container } = render(
      <ClaimFulfillmentHub mode="page" initialToken="tok-confirm-espresso" />
    );

    expect(
      await screen.findByTestId('claim-hub-hold-card-hold-espresso')
    ).toBeInTheDocument();
    expect(screen.getByTestId('claim-hub-hold-card-hold-duvet')).toBeInTheDocument();
    expect(screen.getByTestId('claim-hub-hold-count-badge')).toHaveTextContent('2 Items on Hold');

    // Verify shipping card, pre-mounted polite live region, & copy button
    expect(screen.getByTestId('claim-shipping-address-card')).toHaveTextContent(
      '742 Evergreen Terrace'
    );
    const copyStatusRegion = screen.getByTestId('shipping-address-copy-status');
    expect(copyStatusRegion).toHaveAttribute('role', 'status');
    expect(copyStatusRegion).toHaveAttribute('aria-live', 'polite');
    expect(copyStatusRegion).toHaveAttribute('aria-atomic', 'true');
    expect(copyStatusRegion).toHaveClass('sr-only');
    expect(copyStatusRegion).toHaveTextContent('');

    const copyBtn = screen.getByTestId('copy-shipping-address-button');
    copyBtn.focus();
    await act(async () => {
      fireEvent.click(copyBtn);
    });
    expect(writeTextMock).toHaveBeenCalledWith(
      expect.stringContaining('742 Evergreen Terrace')
    );
    expect(copyStatusRegion).toHaveTextContent('Shipping address copied to clipboard.');
    expect(copyBtn).toHaveFocus();

    // Check accessibility on active two-column multi-item workspace
    const a11yResults = await axe(container);
    expect(a11yResults).toHaveNoViolations();

    // Confirm first item with tracking details
    expect(screen.getByTestId('claim-vendor-link')).toHaveAttribute(
      'href',
      'https://www.crateandbarrel.com/espresso'
    );
    fireEvent.change(screen.getByLabelText(/Retailer Order Number/i), {
      target: { value: 'CB-884120' },
    });
    fireEvent.change(screen.getByLabelText(/Shipping Carrier/i), {
      target: { value: 'FedEx' },
    });
    fireEvent.change(screen.getByLabelText(/Tracking Number/i), {
      target: { value: '774819200123' },
    });

    fireEvent.click(screen.getByTestId('guest-claim-submit-button'));

    expect(
      await screen.findByRole('heading', { name: 'Gift Confirmed!' })
    ).toBeInTheDocument();

    expect(submittedPayloads[0]).toEqual({
      token: 'tok-confirm-espresso',
      retailerOrderNumber: 'CB-884120',
      carrier: 'FedEx',
      trackingNumber: '774819200123',
    });

    // Select second reserved item in the left column and release the reservation
    fireEvent.click(screen.getByTestId('claim-hub-hold-card-hold-duvet'));

    await waitFor(() => {
      expect(screen.getByTestId('claim-vendor-link')).toHaveAttribute(
        'href',
        'https://www.brooklinen.com/sheets'
      );
    });

    fireEvent.click(screen.getByTestId('guest-claim-release-button'));

    expect(
      await screen.findByRole('heading', { name: 'Release Gift Reservation' })
    ).toBeInTheDocument();
    expect(submittedPayloads).toHaveLength(1);

    fireEvent.click(screen.getByTestId('guest-claim-submit-button'));

    expect(
      await screen.findByRole('heading', { name: 'Reservation Released' })
    ).toBeInTheDocument();
    expect(submittedPayloads[1]).toEqual({
      token: 'tok-cancel-duvet',
    });
  });

  it('shows INVITED_HOUSEHOLDS guidance, POST_CLAIM_ONLY pre-claim notice + post-claim shipping reveal, and clickable /guest/claim link on 429 hold cap in RegistryItemCard', async () => {
    server.use(
      http.get('/api/rsvp/session', () =>
        HttpResponse.json({
          success: true,
          data: {
            authenticated: false,
            hasPasscodeSession: true,
          },
        })
      )
    );

    const physicalItem = createMockRegistryItem({
      id: 'card-phys-item',
      name: 'Artisan Stand Mixer',
      description: '5-quart tilt-head stand mixer',
      price: 350,
      category: 'Kitchen',
      itemType: 'PHYSICAL',
      isGroupGift: false,
      purchased: false,
      vendorUrl: 'https://retailer.example.com/mixer',
      image: createMockMedia({
        id: 'img-mixer',
        url: '/images/mixer.jpg',
        altText: 'Artisan Stand Mixer',
      }),
    });

    // 1. INVITED_HOUSEHOLDS blocks passcode-only session with clear notice
    const { unmount } = render(
      <GuestSessionProvider>
        <RegistryItemCard
          item={physicalItem}
          onClose={jest.fn()}
          onContribute={jest.fn()}
          giftAccessTier="INVITED_HOUSEHOLDS"
          shippingDisclosureTier="INVITED_HOUSEHOLDS"
          hasShippingAddress={true}
          shippingAddress={null}
        />
      </GuestSessionProvider>
    );

    expect(
      await screen.findByTestId('invited-households-access-notice')
    ).toHaveTextContent(/Household Invitation Code Required/i);
    expect(
      screen.getByTestId('registry-shipping-disclosure-notice')
    ).toHaveTextContent(/Household Verification Required/i);
    unmount();

    // 2. PASSCODE_GUESTS + POST_CLAIM_ONLY shows pre-claim disclosure notice, renders /guest/claim link on 429 error, and reveals shipping card post-claim
    const mockContribute = jest
      .fn()
      .mockRejectedValueOnce(
        new Error(
          'Too many active gift reservations (2 maximum). Please confirm or cancel your existing reservations on /guest/claim first.'
        )
      )
      .mockResolvedValueOnce({
        ...physicalItem,
        purchased: true,
        claimActions: {
          confirmToken: 'tok-post-confirm',
          cancelToken: 'tok-post-cancel',
          shippingAddress: {
            recipientName: 'Alex & Taylor',
            addressLine1: '900 Pine Street',
            addressLine2: '',
            city: 'Portland',
            state: 'OR',
            zip: '97209',
            country: 'United States',
            phone: '',
            deliveryNotes: '',
          },
        },
      });

    render(
      <GuestSessionProvider>
        <RegistryItemCard
          item={physicalItem}
          onClose={jest.fn()}
          onContribute={mockContribute}
          giftAccessTier="PASSCODE_GUESTS"
          shippingDisclosureTier="POST_CLAIM_ONLY"
          hasShippingAddress={true}
          shippingAddress={null}
        />
      </GuestSessionProvider>
    );

    // Pre-claim notice is shown while raw address is hidden
    expect(
      await screen.findByTestId('registry-shipping-disclosure-notice')
    ).toHaveTextContent(/Revealed After Claiming/i);
    expect(screen.queryByTestId('registry-shipping-address-card')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Your Name/i), {
      target: { value: 'Jordan Guest' },
    });
    fireEvent.change(screen.getByLabelText(/Email Address/i), {
      target: { value: 'jordan@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Claim Gift' }));

    const quotaLink = await screen.findByTestId('hold-quota-claim-hub-link');
    expect(quotaLink).toHaveAttribute('href', '/guest/claim');

    // Retry succeeds and reveals post-claim shipping address card
    fireEvent.click(screen.getByRole('button', { name: 'Claim Gift' }));

    expect(
      await screen.findByTestId('registry-shipping-address-card')
    ).toHaveTextContent('900 Pine Street');
  });

  it('renders shipping disclosure banner and opens two-column My Reserved Gifts modal on RegistryPage', async () => {
    recordStoredSessionClaimHold({
      confirmToken: 'tok-confirm-espresso',
      cancelToken: 'tok-cancel-espresso',
      itemId: 'item-espresso',
      itemName: 'Breville Barista Express Espresso Machine',
      amount: 599.95,
    });

    const pageItem = createMockRegistryItem({
      id: 'item-espresso',
      name: 'Breville Barista Express Espresso Machine',
      description: 'Stainless steel espresso maker',
      price: 599.95,
      category: 'Kitchen',
      itemType: 'PHYSICAL',
      isGroupGift: false,
      purchased: false,
      vendorUrl: 'https://www.crateandbarrel.com/espresso',
      image: createMockMedia({
        id: 'img-esp',
        url: '/images/espresso.jpg',
        altText: 'Espresso Machine',
      }),
    });

    server.use(
      http.get('/api/rsvp/session', () =>
        HttpResponse.json({
          success: true,
          data: {
            authenticated: false,
            hasPasscodeSession: true,
          },
        })
      ),
      http.get('/api/registry/capabilities', () =>
        HttpResponse.json({
          success: true,
          data: {
            cardCheckoutEnabled: false,
            stripePublishableKey: null,
            giftAccessTier: 'PASSCODE_GUESTS',
            shippingDisclosureTier: 'POST_CLAIM_ONLY',
            maxPendingReservations: 5,
            hasShippingAddress: true,
          },
        })
      ),
      http.get('/api/registry', () =>
        HttpResponse.json({
          success: true,
          data: {
            items: [pageItem],
            nextCursor: null,
            totalCount: 1,
          },
        })
      ),
      http.post('/api/registry/claim', async ({ request }) => {
        const body = (await request.json()) as {
          action?: string;
          hub?: boolean;
          tokens?: string[];
        };
        if (body.action === 'preview' && body.hub) {
          return HttpResponse.json({
            success: true,
            data: mockMultiHoldResponse,
          });
        }
        return HttpResponse.json({ success: false, error: 'Unexpected request' }, { status: 400 });
      })
    );

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <RegistryPage />
        </ToastProvider>
      </QueryClientProvider>
    );

    expect(
      await screen.findByTestId('registry-page-shipping-disclosure-notice')
    ).toHaveTextContent(/Couple's Shipping Address Revealed After Reserving a Gift/i);

    const openHubBtn = screen.getByTestId('open-claim-hub-button');
    expect(openHubBtn).toHaveTextContent('My Reserved Gifts');
    expect(within(openHubBtn).getByText('1')).toBeInTheDocument();

    fireEvent.click(openHubBtn);

    const modalHub = await screen.findByTestId('claim-fulfillment-hub');
    expect(
      within(modalHub).getByRole('heading', {
        name: /My Reserved Gifts & Fulfillment Hub/i,
      })
    ).toBeInTheDocument();
    expect(
      await within(modalHub).findByTestId('claim-shipping-address-card')
    ).toHaveTextContent('742 Evergreen Terrace');
  });

  it('links household invitation code input to FormMessage via aria-describedby in both error and empty states', async () => {
    server.use(
      http.post('/api/registry/claim', () =>
        HttpResponse.json(
          { success: false, error: 'Reservation link expired.' },
          { status: 404 }
        )
      ),
      http.post('/api/registry/validate-code', () =>
        HttpResponse.json(
          { valid: false, error: 'Invitation code not found.' },
          { status: 404 }
        )
      )
    );

    // 1. Error-state household lookup form
    const { unmount } = render(
      <GuestSessionProvider>
        <ClaimFulfillmentHub mode="page" initialToken="expired-token" />
      </GuestSessionProvider>
    );

    const errorStateInput = await screen.findByLabelText(/Household Invitation Code/i);
    fireEvent.change(errorStateInput, { target: { value: 'BADCODE1' } });
    fireEvent.click(screen.getByRole('button', { name: /Load My Reserved Gifts/i }));

    const errorStateAlert = await screen.findByText('Invitation code not found.');
    expect(errorStateAlert).toHaveAttribute('role', 'alert');
    expect(errorStateAlert.id).toBeTruthy();
    expect(errorStateInput).toHaveAttribute('aria-invalid', 'true');
    expect(errorStateInput.getAttribute('aria-describedby')?.split(/\s+/)).toContain(
      errorStateAlert.id
    );

    unmount();

    // 2. Empty-state household lookup form
    render(
      <GuestSessionProvider>
        <ClaimFulfillmentHub mode="page" />
      </GuestSessionProvider>
    );

    fireEvent.click(await screen.findByTestId('claim-hub-household-lookup-toggle'));
    const emptyStateInput = screen.getByLabelText(/Household Invitation Code/i);
    fireEvent.change(emptyStateInput, { target: { value: 'BADCODE2' } });
    fireEvent.click(screen.getByRole('button', { name: /Verify Code/i }));

    const emptyStateAlert = await screen.findByText('Invitation code not found.');
    expect(emptyStateAlert).toHaveAttribute('role', 'alert');
    expect(emptyStateAlert.id).toBeTruthy();
    expect(emptyStateInput).toHaveAttribute('aria-invalid', 'true');
    expect(emptyStateInput.getAttribute('aria-describedby')?.split(/\s+/)).toContain(
      emptyStateAlert.id
    );
  });

  it('prunes finalized tokens per-token on hub fetch and decrements the My Reserved Gifts badge count', async () => {
    recordStoredSessionClaimHold({
      confirmToken: 'tok-active-1',
      cancelToken: 'tok-active-cancel-1',
      itemId: 'item-active',
      itemName: 'Espresso Machine',
      amount: 350,
    });
    recordStoredSessionClaimHold({
      confirmToken: 'tok-finalized-2',
      cancelToken: 'tok-finalized-cancel-2',
      itemId: 'item-finalized',
      itemName: 'Toaster Oven',
      amount: 180,
    });

    const item = createMockRegistryItem({
      id: 'item-active',
      name: 'Espresso Machine',
      price: 350,
      image: createMockMedia({ id: 'm-badge', url: '/images/mixer.jpg', altText: 'Espresso Machine' }),
    });

    server.use(
      http.get('/api/registry/items', () => HttpResponse.json([item])),
      http.get('/api/registry/stores', () => HttpResponse.json({ stores: [] })),
      http.get('/api/registry/capabilities', () =>
        HttpResponse.json({
          success: true,
          data: {
            cardCheckoutEnabled: false,
            stripePublishableKey: null,
            giftAccessTier: 'PASSCODE_GUESTS',
            shippingDisclosureTier: 'POST_CLAIM_ONLY',
            maxPendingReservations: 5,
            hasShippingAddress: true,
          },
        })
      ),
      http.post('/api/registry/claim', () =>
        HttpResponse.json({
          holds: [
            {
              contributorId: 'contrib-active',
              status: 'RESERVED',
              amount: 350,
              createdAt: new Date().toISOString(),
              itemId: 'item-active',
              itemName: 'Espresso Machine',
              itemDescription: 'Barista machine',
              itemImageUrl: null,
              itemCategory: 'Kitchen',
              itemType: 'PHYSICAL',
              isGroupGift: false,
              vendorUrl: null,
              paymentHandle: null,
              paymentHandleType: null,
              retailerOrderNumber: null,
              carrier: null,
              trackingNumber: null,
              confirmToken: 'tok-active-1',
              cancelToken: 'tok-active-cancel-1',
            },
            {
              contributorId: 'contrib-finalized',
              status: 'CONFIRMED',
              amount: 180,
              createdAt: new Date().toISOString(),
              itemId: 'item-finalized',
              itemName: 'Toaster Oven',
              itemDescription: 'Countertop oven',
              itemImageUrl: null,
              itemCategory: 'Kitchen',
              itemType: 'PHYSICAL',
              isGroupGift: false,
              vendorUrl: null,
              paymentHandle: null,
              paymentHandleType: null,
              retailerOrderNumber: null,
              carrier: null,
              trackingNumber: null,
              confirmToken: 'tok-finalized-2',
              cancelToken: 'tok-finalized-cancel-2',
            },
          ],
          maxPendingReservations: 5,
          coupleNames: 'Jordan & Casey',
          shippingAddress: null,
          selectedContributorId: 'contrib-active',
          selectedAction: 'confirm',
        })
      )
    );

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <GuestSessionProvider>
            <RegistryPage />
          </GuestSessionProvider>
        </ToastProvider>
      </QueryClientProvider>
    );

    const openHubBtn = await screen.findByTestId('open-claim-hub-button');
    expect(within(openHubBtn).getByText('2')).toBeInTheDocument();

    fireEvent.click(openHubBtn);
    await screen.findByTestId('claim-fulfillment-hub');

    await waitFor(() => {
      expect(readStoredSessionClaimHolds().map((h) => h.confirmToken)).toEqual([
        'tok-active-1',
      ]);
      expect(within(openHubBtn).getByText('1')).toBeInTheDocument();
    });
  });

  it('guards modal X close button with discard confirmation when ClaimFulfillmentHub has unsaved tracking input', async () => {
    server.use(
      http.post('/api/registry/claim', () =>
        HttpResponse.json({
          ...mockMultiHoldResponse,
          holds: [mockMultiHoldResponse.holds[0]],
          selectedContributorId: mockMultiHoldResponse.holds[0].contributorId,
        })
      )
    );

    const onClose = jest.fn();

    function HubDialogHarness() {
      const [isDirty, setIsDirty] = useState(false);
      return (
        <Dialog isOpen={true} onClose={onClose} isDirty={isDirty} aria-labelledby="hub-dirty-title">
          <ClaimFulfillmentHub
            mode="modal"
            initialToken={mockMultiHoldResponse.holds[0].confirmToken}
            titleId="hub-dirty-title"
            onClose={onClose}
            onDirtyChange={setIsDirty}
          />
        </Dialog>
      );
    }

    render(
      <ToastProvider>
        <GuestSessionProvider>
          <HubDialogHarness />
        </GuestSessionProvider>
      </ToastProvider>
    );

    const orderInput = await screen.findByLabelText(/Retailer Order Number/i);
    fireEvent.change(orderInput, { target: { value: 'ORD-999' } });

    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
    const alertDialog = await screen.findByRole('alertdialog');
    expect(onClose).not.toHaveBeenCalled();

    // Cancel keeps modal open
    fireEvent.click(within(alertDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();

    // Confirm closes modal
    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
    const confirmDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('persists resolved RESERVED holds for reloads while skipping non-RESERVED and incomplete holds, and strips ?token= only after preview succeeds', async () => {
    window.history.replaceState({}, '', '/guest/claim?token=tok-confirm-espresso&ref=email');
    const previewRequests: Array<Record<string, unknown>> = [];

    server.use(
      http.post('/api/registry/claim', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        previewRequests.push(body);
        return HttpResponse.json({
          success: true,
          data: {
            ...mockMultiHoldResponse,
            holds: [
              mockMultiHoldResponse.holds[0],
              {
                ...mockMultiHoldResponse.holds[1],
                contributorId: 'hold-confirmed',
                status: 'CONFIRMED',
                confirmToken: 'tok-confirmed-skip',
                cancelToken: 'tok-confirmed-cancel-skip',
                itemId: 'item-confirmed-skip',
              },
              {
                ...mockMultiHoldResponse.holds[1],
                contributorId: 'hold-incomplete',
                status: 'RESERVED',
                confirmToken: 'tok-incomplete-confirm',
                cancelToken: '',
                itemId: 'item-incomplete',
              },
            ],
            selectedContributorId: 'hold-espresso',
          },
        });
      })
    );

    const { unmount } = render(
      <GuestSessionProvider>
        <ClaimFulfillmentHub mode="page" initialToken="tok-confirm-espresso" />
      </GuestSessionProvider>
    );

    expect(
      await screen.findByTestId('claim-hub-hold-card-hold-espresso')
    ).toBeInTheDocument();

    // Only the valid RESERVED hold with confirmToken, cancelToken, and itemId is persisted
    const stored = readStoredSessionClaimHolds();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      confirmToken: 'tok-confirm-espresso',
      cancelToken: 'tok-cancel-espresso',
      itemId: 'item-espresso',
      itemName: 'Breville Barista Express Espresso Machine',
      amount: 599.95,
    });

    // ?token= is stripped after preview succeeds while preserving other query params
    expect(window.location.search).toBe('?ref=email');
    // Same-tab persistence must not trigger a duplicate preview fetch
    expect(previewRequests).toHaveLength(1);

    unmount();

    // Simulated reload without ?token= in the URL recovers the active hold from storage
    render(
      <GuestSessionProvider>
        <ClaimFulfillmentHub mode="page" />
      </GuestSessionProvider>
    );

    expect(
      await screen.findByTestId('claim-hub-hold-card-hold-espresso')
    ).toBeInTheDocument();
    expect(previewRequests).toHaveLength(2);
    expect(previewRequests[1]).toMatchObject({
      action: 'preview',
      hub: true,
      tokens: ['tok-confirm-espresso'],
    });
  });

  it('keeps ?token= in the URL on transient load error and recovers when clicking Try Again', async () => {
    window.history.replaceState({}, '', '/guest/claim?token=tok-confirm-espresso&ref=email');
    let attempt = 0;

    server.use(
      http.post('/api/registry/claim', async () => {
        attempt += 1;
        if (attempt === 1) {
          return HttpResponse.json(
            { success: false, error: 'Unable to load your gift reservation right now.' },
            { status: 503 }
          );
        }
        return HttpResponse.json({
          success: true,
          data: {
            ...mockMultiHoldResponse,
            holds: [mockMultiHoldResponse.holds[0]],
            selectedContributorId: 'hold-espresso',
          },
        });
      })
    );

    const { container } = render(
      <GuestSessionProvider>
        <ClaimFulfillmentHub mode="page" initialToken="tok-confirm-espresso" />
      </GuestSessionProvider>
    );

    const errorAlert = await screen.findByTestId('guest-claim-error');
    expect(errorAlert).toHaveTextContent('Unable to load your gift reservation right now.');
    // ?token= remains in the URL while preview failed so browser reload still recovers
    expect(window.location.search).toBe('?token=tok-confirm-espresso&ref=email');

    const retryBtn = within(errorAlert).getByRole('button', { name: 'Try Again' });
    expect(retryBtn).toBeInTheDocument();

    const a11yErrorState = await axe(container);
    expect(a11yErrorState).toHaveNoViolations();

    fireEvent.click(retryBtn);

    expect(
      await screen.findByTestId('claim-hub-hold-card-hold-espresso')
    ).toBeInTheDocument();
    expect(attempt).toBe(2);
    expect(readStoredSessionClaimHolds().map((h) => h.confirmToken)).toEqual([
      'tok-confirm-espresso',
    ]);
    expect(window.location.search).toBe('?ref=email');
  });

  it('handles blocked browser storage gracefully without throwing on preview success', async () => {
    window.history.replaceState({}, '', '/guest/claim?token=tok-confirm-espresso');
    const originalLocalStorage = window.localStorage;
    const originalSessionStorage = window.sessionStorage;

    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('localStorage blocked');
      },
    });
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get: () => {
        throw new Error('sessionStorage blocked');
      },
    });

    server.use(
      http.post('/api/registry/claim', () =>
        HttpResponse.json({
          success: true,
          data: {
            ...mockMultiHoldResponse,
            holds: [mockMultiHoldResponse.holds[0]],
            selectedContributorId: 'hold-espresso',
          },
        })
      )
    );

    try {
      render(
        <GuestSessionProvider>
          <ClaimFulfillmentHub mode="page" initialToken="tok-confirm-espresso" />
        </GuestSessionProvider>
      );

      expect(
        await screen.findByTestId('claim-hub-hold-card-hold-espresso')
      ).toBeInTheDocument();
      expect(window.location.search).toBe('');
    } finally {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: originalLocalStorage,
      });
      Object.defineProperty(window, 'sessionStorage', {
        configurable: true,
        value: originalSessionStorage,
      });
    }
  });
});
