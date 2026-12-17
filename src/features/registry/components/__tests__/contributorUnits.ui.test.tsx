import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/server';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { checkAdminClient } from '@/core/auth/auth.client';
import { createMockMedia } from '@/testing/factories/mediaFactory';
import { createMockRegistryItem } from '@/testing/factories/registryFactory';
import { ClaimFulfillmentHub } from '../ClaimFulfillmentHub';
import RegistryItemCard from '../RegistryItemCard';
import RegistryItemForm from '../RegistryItemForm';
import RegistryPage from '../../pages/index';
import { GuestSessionProvider } from '../../context/GuestSessionContext';
import type { ClaimHubResponse, RegistryItem } from '../../types';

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

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: jest.fn(),
  }),
}));

jest.mock('@/core/auth/auth.client');
const mockedCheckAdminClient = checkAdminClient as jest.Mock;

const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

describe('Persisted contributor units UI (Form, Card, Claim Hub, Dirty Close)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.sessionStorage.clear();
    mockedCheckAdminClient.mockResolvedValue(false);
  });

  describe('AC3: RegistryItemForm quantity floor and unit-claim guardrail', () => {
    it('shows inline error and blocks submit when lowering quantity below claimed units', async () => {
      const onSubmit = jest.fn().mockResolvedValue(undefined);
      const existingItem = createMockRegistryItem({
        id: 'item-floor',
        name: 'Ceramic Dinner Plates',
        price: 45,
        quantity: 4,
        itemType: 'PHYSICAL',
        isGroupGift: true,
        amountContributed: 135,
        contributors: [
          {
            id: 'c-1',
            name: 'Guest A',
            isPlusOne: false,
            amount: 135,
            refundedAmount: 0,
            unitCount: 3,
            status: 'CONFIRMED',
            coverFee: false,
            feeAmount: 0,
            date: new Date().toISOString(),
            thankYouStatus: 'Unsent',
            thankYouSentAt: null,
            transactionTimestamp: null,
          },
        ],
      });

      render(
        <RegistryItemForm
          mode="edit"
          initialValues={existingItem}
          onSubmit={onSubmit}
          onCancel={jest.fn()}
        />
      );

      // Whole-unit persisted claims should NOT lock the group gift checkbox
      const groupCheckbox = screen.getByLabelText(/Group Gift/i);
      expect(groupCheckbox).not.toBeDisabled();

      const quantityInput = screen.getByLabelText(/^Quantity/i);
      fireEvent.change(quantityInput, { target: { value: '2' } });

      expect(screen.getByTestId('quantity-floor-error')).toHaveTextContent(
        /Quantity cannot be lower than the 3 already claimed units/i
      );

      const submitBtn = screen.getByRole('button', { name: /Save|Update/i });
      fireEvent.click(submitBtn);
      expect(onSubmit).not.toHaveBeenCalled();
    });
  });

  describe('AC4: RegistryItemCard mode toggle and unit receipt', () => {
    it('toggles between custom amount and whole-unit Select on group-enabled multi-quantity physical items and copies unit receipt', async () => {
      const writeText = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      server.use(
        http.get('/api/rsvp/session', () =>
          HttpResponse.json({
            success: true,
            data: { authenticated: false, hasPasscodeSession: true },
          })
        )
      );

      const onContributeSpy = jest.fn();
      const onContribute = async (
        itemId: string,
        name: string,
        amount: number,
        code?: string,
        msg?: string,
        cover?: boolean,
        email?: string,
        pi?: string,
        order?: unknown,
        addr?: unknown,
        secret?: string,
        unitCount?: number
      ) => {
        onContributeSpy(
          itemId,
          name,
          amount,
          code,
          msg,
          cover,
          email,
          pi,
          order,
          addr,
          secret,
          unitCount
        );
        return {
          id: 'item-group-multi',
          amountContributed: 90,
        };
      };

      const groupMultiItem = createMockRegistryItem({
        id: 'item-group-multi',
        name: 'Handblown Wine Glasses',
        description: 'Set of crystal wine glasses',
        price: 45,
        quantity: 4,
        itemType: 'PHYSICAL',
        isGroupGift: true,
        paymentHandleType: 'Venmo',
        paymentHandle: '@couple-venmo',
        amountContributed: 0,
        contributors: [],
      });

      const { container } = render(
        <QueryClientProvider client={createTestQueryClient()}>
          <GuestSessionProvider>
            <ToastProvider>
              <RegistryItemCard
                item={groupMultiItem}
                onClose={jest.fn()}
                onContribute={onContribute}
                giftAccessTier="PASSCODE_GUESTS"
                defaultPaymentHandleType="Venmo"
                defaultPaymentHandle="@couple-venmo"
              />
            </ToastProvider>
          </GuestSessionProvider>
        </QueryClientProvider>
      );

      // Mode toggle appears for group-enabled multi-quantity physical item
      expect(screen.getByTestId('group-purchase-mode-toggle')).toBeInTheDocument();
      expect(screen.queryByTestId('unit-quantity-select')).not.toBeInTheDocument();

      // Switch to Buy whole units mode
      fireEvent.click(screen.getByTestId('group-mode-units-btn'));
      const unitSelect = screen.getByTestId('unit-quantity-select');
      expect(unitSelect).toBeInTheDocument();

      fireEvent.change(unitSelect, { target: { value: '2' } });
      fireEvent.change(screen.getByPlaceholderText('Jane Doe'), {
        target: { value: 'Jordan Lee' },
      });
      fireEvent.change(screen.getByPlaceholderText('jane@example.com'), {
        target: { value: 'jordan@example.com' },
      });

      const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
      expect(submitBtn).toBeTruthy();
      fireEvent.click(submitBtn);

      await waitFor(() => {
        expect(onContributeSpy).toHaveBeenCalledTimes(1);
      });
      // 3rd arg = amount (2 * 45 = 90), 12th arg = unitCount (2)
      expect(onContributeSpy.mock.calls[0][2]).toBe(90);
      expect(onContributeSpy.mock.calls[0][11]).toBe(2);

      // Copy receipt includes formatted Quantity line
      const copyReceiptBtn = await screen.findByRole('button', { name: /Copy Receipt/i });
      fireEvent.click(copyReceiptBtn);

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledTimes(1);
      });
      expect(writeText.mock.calls[0][0]).toContain('Quantity: 2 units ($45.00 each)');
    });

    it('displays per-unit and total pricing for multi-quantity non-group physical items and supports partial-unit confirmation in post-claim card', async () => {
      const submittedClaimPayloads: Array<Record<string, unknown>> = [];
      const onItemUpdated = jest.fn();

      const multiUnitPhysicalItem = createMockRegistryItem({
        id: 'item-plates-multi',
        name: 'Artisan Ceramic Dinner Plates',
        description: 'Hand-thrown stoneware plates, set of four.',
        price: 75,
        quantity: 4,
        itemType: 'PHYSICAL',
        isGroupGift: false,
        amountContributed: 0,
        contributors: [],
      });

      const serverReleasedItem: RegistryItem = {
        ...multiUnitPhysicalItem,
        amountContributed: 150,
        purchased: false,
      };

      server.use(
        http.get('/api/rsvp/session', () =>
          HttpResponse.json({
            success: true,
            data: { authenticated: false, hasPasscodeSession: true },
          })
        ),
        http.post('/api/registry/claim', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          submittedClaimPayloads.push(body);
          return HttpResponse.json({
            success: true,
            data: {
              action: 'confirm',
              changed: true,
              status: 'CONFIRMED',
              amount: 150,
              unitCount: 2,
              item: serverReleasedItem,
            },
          });
        })
      );

      const onContribute = jest.fn().mockResolvedValue({
        ...multiUnitPhysicalItem,
        amountContributed: 300,
        purchased: true,
        claimActions: {
          status: 'RESERVED',
          confirmToken: 'tok-confirm-plates-card',
          cancelToken: 'tok-cancel-plates-card',
        },
      });

      const { container } = render(
        <QueryClientProvider client={createTestQueryClient()}>
          <GuestSessionProvider>
            <ToastProvider>
              <RegistryItemCard
                item={multiUnitPhysicalItem}
                onClose={jest.fn()}
                onContribute={onContribute}
                onItemUpdated={onItemUpdated}
                giftAccessTier="PASSCODE_GUESTS"
              />
            </ToastProvider>
          </GuestSessionProvider>
        </QueryClientProvider>
      );

      // Price header displays both per-unit price and total target for non-group multi-quantity physical items
      expect(screen.getByTestId('item-price-header')).toHaveTextContent(
        'Price: $75.00 each ($300.00 total)'
      );
      expect(screen.getByTestId('item-unit-count-badge')).toHaveTextContent(
        '4 of 4 remaining (0 claimed)'
      );

      // Reserve 4 units
      const reserveUnitSelect = screen.getByTestId('unit-quantity-select');
      fireEvent.change(reserveUnitSelect, { target: { value: '4' } });
      fireEvent.change(screen.getByPlaceholderText('Jane Doe'), {
        target: { value: 'Taylor Morgan' },
      });
      fireEvent.change(screen.getByPlaceholderText('jane@example.com'), {
        target: { value: 'taylor@example.com' },
      });

      const submitBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
      fireEvent.click(submitBtn);

      // Post-claim card renders Units to Confirm selector with dynamic release helper text
      const confirmUnitsSelect = await screen.findByTestId('claim-units-to-confirm-select');
      expect(confirmUnitsSelect).toHaveValue('4');
      expect(screen.getByTestId('claim-units-helper-text')).toHaveTextContent(
        'All 4 reserved units will be confirmed.'
      );

      fireEvent.change(confirmUnitsSelect, { target: { value: '2' } });
      expect(screen.getByTestId('claim-units-helper-text')).toHaveTextContent(
        'Release remaining 2 units ($150.00) back to the registry.'
      );

      fireEvent.click(screen.getByTestId('post-claim-confirm-button'));

      await waitFor(() => {
        expect(submittedClaimPayloads).toHaveLength(1);
      });
      expect(submittedClaimPayloads[0]).toEqual({
        token: 'tok-confirm-plates-card',
        confirmedUnitCount: 2,
      });
      expect(onItemUpdated).toHaveBeenCalledWith(serverReleasedItem);
    });
  });

  describe('AC5: ClaimFulfillmentHub unit badges, partial-unit confirm, two-step release, and focus handoff', () => {
    it('displays unit badges, submits confirmedUnitCount for partial release, requires cancel confirmation, and hands off focus cleanly', async () => {
      const submittedPayloads: Array<Record<string, unknown>> = [];

      const hubResponse: ClaimHubResponse = {
        coupleNames: 'Elena & Julian',
        shippingAddress: {
          recipientName: 'Elena & Julian',
          addressLine1: '123 Olive St',
          addressLine2: '',
          city: 'Austin',
          state: 'TX',
          zip: '78701',
          country: 'USA',
          phone: '',
          deliveryNotes: '',
        },
        maxPendingReservations: 3,
        holds: [
          {
            contributorId: 'hold-plates',
            itemId: 'item-plates',
            itemName: 'Ceramic Dinner Plates',
            itemDescription: 'Stoneware dinner plates',
            itemImageUrl: '/images/plates.jpg',
            itemType: 'PHYSICAL',
            isGroupGift: false,
            amount: 135,
            unitCount: 3,
            unitPrice: 45,
            requestedUnits: 4,
            status: 'RESERVED',
            createdAt: new Date().toISOString(),
            vendorUrl: 'https://example.com/plates',
            paymentHandle: null,
            paymentHandleType: null,
            retailerOrderNumber: null,
            carrier: null,
            trackingNumber: null,
            confirmToken: 'tok-confirm-plates',
            cancelToken: 'tok-cancel-plates',
          },
          {
            contributorId: 'hold-bowls',
            itemId: 'item-bowls',
            itemName: 'Pasta Bowls',
            itemDescription: 'Set of 2 ceramic bowls',
            itemImageUrl: '/images/bowls.jpg',
            itemType: 'PHYSICAL',
            isGroupGift: false,
            amount: 60,
            unitCount: 2,
            unitPrice: 30,
            requestedUnits: 2,
            status: 'RESERVED',
            createdAt: new Date().toISOString(),
            vendorUrl: 'https://example.com/bowls',
            paymentHandle: null,
            paymentHandleType: null,
            retailerOrderNumber: null,
            carrier: null,
            trackingNumber: null,
            confirmToken: 'tok-confirm-bowls',
            cancelToken: 'tok-cancel-bowls',
          },
        ],
      };

      server.use(
        http.post('/api/registry/claim', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          if (body.action === 'preview') {
            return HttpResponse.json({ success: true, data: hubResponse });
          }
          submittedPayloads.push(body);
          if (body.token === 'tok-confirm-plates') {
            return HttpResponse.json({
              success: true,
              data: {
                action: 'confirm',
                changed: true,
                status: 'CONFIRMED',
                amount: 90,
                unitCount: 2,
              },
            });
          }
          return HttpResponse.json({
            success: true,
            data: {
              action: 'cancel',
              changed: true,
              status: 'CANCELLED',
            },
          });
        })
      );

      render(
        <ToastProvider>
          <ClaimFulfillmentHub mode="page" initialToken="tok-confirm-plates" />
        </ToastProvider>
      );

      // Unit badge is displayed on the left hold card
      const unitBadge = await screen.findByTestId('claim-hub-hold-units-hold-plates');
      expect(unitBadge).toHaveTextContent('3 of 4 units reserved · $45.00 each');

      // Units to Confirm selector defaults to 3 and allows partial release to 2
      const unitsSelect = screen.getByTestId('claim-units-to-confirm-select');
      expect(unitsSelect).toHaveValue('3');
      fireEvent.change(unitsSelect, { target: { value: '2' } });

      fireEvent.click(screen.getByTestId('guest-claim-submit-button'));

      expect(
        await screen.findByRole('heading', { name: 'Gift Confirmed!' })
      ).toBeInTheDocument();

      // Partial-unit payload sent confirmedUnitCount: 2
      expect(submittedPayloads[0]).toEqual({
        token: 'tok-confirm-plates',
        confirmedUnitCount: 2,
      });

      // Focus handed off to completed confirmation region (never BODY)
      await waitFor(() => {
        expect(document.activeElement).not.toBe(document.body);
      });

      // Switch to second hold and test two-step Release Reservation
      fireEvent.click(screen.getByTestId('claim-hub-hold-card-hold-bowls'));
      await waitFor(() => {
        expect(screen.getByTestId('guest-claim-release-button')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByTestId('guest-claim-release-button'));
      // Should NOT have submitted yet — must show confirmation view first
      expect(submittedPayloads).toHaveLength(1);
      expect(
        await screen.findByRole('heading', { name: 'Release Gift Reservation' })
      ).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('guest-claim-submit-button'));
      expect(
        await screen.findByRole('heading', { name: 'Reservation Released' })
      ).toBeInTheDocument();
      expect(submittedPayloads[1]).toEqual({ token: 'tok-cancel-bowls' });
      await waitFor(() => {
        expect(document.activeElement).not.toBe(document.body);
      });
    });
  });

  describe('AC6: RegistryPage Dialog modals guard unsaved drafts on Escape', () => {
    it('prompts before discarding unsaved input when pressing Escape on RegistryItemCard Dialog', async () => {
      const sampleItem = createMockRegistryItem({
        id: 'item-dirty-guard',
        name: 'Espresso Kettle',
        description: 'Pour-over electric kettle',
        category: 'Kitchen',
        price: 120,
        quantity: 2,
        itemType: 'PHYSICAL',
        isGroupGift: false,
        amountContributed: 0,
        contributors: [],
        image: createMockMedia({ url: '/images/kettle.jpg', altText: 'Espresso Kettle' }),
      });

      server.use(
        http.get('/api/rsvp/session', () =>
          HttpResponse.json({
            success: true,
            data: { authenticated: false, hasPasscodeSession: true },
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
              hasShippingAddress: false,
            },
          })
        ),
        http.get('/api/registry/items', () =>
          HttpResponse.json({
            success: true,
            data: {
              items: [sampleItem],
              total: 1,
              page: 1,
              limit: 100,
            },
          })
        ),
        http.get('/api/registry/claim', () =>
          HttpResponse.json({
            success: true,
            data: {
              coupleNames: 'Elena & Julian',
              shippingDisclosureTier: 'POST_CLAIM_ONLY',
              hasShippingAddress: false,
              shippingAddress: null,
              maxPendingReservations: 3,
              activeReservedCount: 0,
              holds: [],
            },
          })
        )
      );

      render(
        <QueryClientProvider client={createTestQueryClient()}>
          <GuestSessionProvider>
            <ToastProvider>
              <RegistryPage />
            </ToastProvider>
          </GuestSessionProvider>
        </QueryClientProvider>
      );

      const claimBtn = await screen.findByRole('button', {
        name: /Claim Gift: Espresso Kettle/i,
      });
      fireEvent.click(claimBtn);

      const nameInput = await screen.findByPlaceholderText('Jane Doe');
      fireEvent.change(nameInput, { target: { value: 'Unsaved Guest' } });

      fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });

      // Dialog stays open and displays unsaved changes guard instead of silently closing
      expect(await screen.findByText(/Discard|unsaved changes/i)).toBeInTheDocument();
      expect(screen.getByPlaceholderText('Jane Doe')).toHaveValue('Unsaved Guest');
    });
  });
});
