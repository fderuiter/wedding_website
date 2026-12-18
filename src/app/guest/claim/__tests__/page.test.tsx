import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { axe, toHaveNoViolations } from 'jest-axe';
import GuestClaimPage from '../page';

const CLAIM_HUB_STORAGE_KEY = 'wedding_registry_claim_hub_tokens_v1';

expect.extend(toHaveNoViolations);

let mockSearchToken: string | null = 'signed-confirm-token-123';

jest.mock('next/navigation', () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === 'token' ? mockSearchToken : null),
  }),
}));

function passcodeSessionResponse() {
  return Promise.resolve({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => ({
      success: true,
      data: {
        authenticated: false,
        isVerified: false,
        hasPasscodeSession: true,
      },
    }),
  });
}

describe('GuestClaimPage (/guest/claim)', () => {
  const mockFetch = jest.fn();

  beforeEach(() => {
    mockSearchToken = 'signed-confirm-token-123';
    mockFetch.mockReset();
    window.localStorage.clear();
    window.sessionStorage.clear();
    (global.fetch as unknown) = mockFetch as unknown as typeof fetch;
    (window.fetch as unknown) = mockFetch as unknown as typeof fetch;
  });

  it('loads gift preview via POST JSON body without mutating state, strips ?token= from browser URL, confirms only on explicit form submit, and passes axe', async () => {
    window.history.replaceState({}, '', '/guest/claim?token=signed-confirm-token-123&ref=email');
    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/session') {
        return passcodeSessionResponse();
      }
      if (url === '/api/registry/claim' && options?.method === 'POST') {
        const parsed = JSON.parse(String(options.body || '{}')) as Record<string, unknown>;
        if (parsed.action === 'preview') {
          return Promise.resolve({
            ok: true,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({
              success: true,
              data: {
                action: 'confirm',
                status: 'RESERVED',
                amount: 125,
                itemId: 'item-1',
                itemName: 'Kyoto Ryokan Fund',
                itemType: 'CASH_FUND',
                isGroupGift: true,
                vendorUrl: null,
                paymentHandle: '@alex-taylor',
                paymentHandleType: 'Venmo',
              },
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            success: true,
            data: {
              action: 'confirm',
              status: 'CONFIRMED',
              changed: true,
            },
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    const { container } = render(<GuestClaimPage />);

    expect(await screen.findByRole('heading', { name: 'Confirm Your Wedding Gift' })).toBeInTheDocument();
    expect(screen.getByText('Kyoto Ryokan Fund')).toBeInTheDocument();
    expect(screen.getByText('$125.00')).toBeInTheDocument();
    expect(screen.getByText('Reserved')).toBeInTheDocument();

    // Token must be stripped from the browser address bar while preserving other query params
    expect(window.location.search).toBe('?ref=email');

    // Ensure no GET request ever carried ?token= and preview alone did NOT trigger any mutation POST
    expect(
      mockFetch.mock.calls.some(([url]) => String(url).includes('token='))
    ).toBe(false);
    const mutationPostsBeforeSubmit = mockFetch.mock.calls.filter(([url, opts]) => {
      if (url !== '/api/registry/claim' || (opts as RequestInit | undefined)?.method !== 'POST') {
        return false;
      }
      const parsed = JSON.parse(String((opts as RequestInit).body || '{}')) as Record<string, unknown>;
      return parsed.action !== 'preview';
    });
    expect(mutationPostsBeforeSubmit).toHaveLength(0);

    const a11yBefore = await axe(container);
    expect(a11yBefore).toHaveNoViolations();

    // Explicit form submission mutates RESERVED -> CONFIRMED
    fireEvent.click(screen.getByTestId('guest-claim-submit-button'));

    expect(await screen.findByRole('heading', { name: 'Gift Confirmed!' })).toBeInTheDocument();
    expect(screen.getByTestId('guest-claim-completed')).toHaveTextContent('Confirmed');

    const mutationPostsAfterSubmit = mockFetch.mock.calls.filter(([url, opts]) => {
      if (url !== '/api/registry/claim' || (opts as RequestInit | undefined)?.method !== 'POST') {
        return false;
      }
      const parsed = JSON.parse(String((opts as RequestInit).body || '{}')) as Record<string, unknown>;
      return parsed.action !== 'preview';
    });
    expect(mutationPostsAfterSubmit).toHaveLength(1);

    const a11yAfter = await axe(container);
    expect(a11yAfter).toHaveNoViolations();
  });

  it('supports explicit reservation cancellation via signed cancel link', async () => {
    mockSearchToken = 'signed-cancel-token-456';
    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/session') {
        return passcodeSessionResponse();
      }
      if (url === '/api/registry/claim' && options?.method === 'POST') {
        const parsed = JSON.parse(String(options.body || '{}')) as Record<string, unknown>;
        if (parsed.action === 'preview') {
          return Promise.resolve({
            ok: true,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({
              success: true,
              data: {
                action: 'cancel',
                status: 'RESERVED',
                amount: 80,
                itemId: 'item-2',
                itemName: 'French Press',
                itemType: 'PHYSICAL',
                isGroupGift: false,
                vendorUrl: 'https://vendor.example.com/press',
                paymentHandle: null,
                paymentHandleType: null,
              },
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            success: true,
            data: {
              action: 'cancel',
              status: 'CANCELLED',
              changed: true,
            },
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    render(<GuestClaimPage />);

    expect(await screen.findByRole('heading', { name: 'Release Gift Reservation' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Cancellation' }));

    expect(await screen.findByRole('heading', { name: 'Reservation Released' })).toBeInTheDocument();
    expect(screen.getByTestId('guest-claim-completed')).toHaveTextContent('cancelled');
  });

  it('skips /api/registry/claim and renders neutral My Reserved Gifts empty state for passcode guests without holds', async () => {
    mockSearchToken = null;
    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/registry/session') {
        return passcodeSessionResponse();
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    const { container } = render(<GuestClaimPage />);

    expect(await screen.findByTestId('claim-hub-empty-state')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'My Reserved Gifts' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'No Active Gift Reservations' })
    ).toBeInTheDocument();
    expect(screen.queryByTestId('guest-claim-error')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('claim-hub-browse-registry-action')).toHaveAttribute(
      'href',
      '/registry'
    );

    const toggleBtn = screen.getByTestId('claim-hub-household-lookup-toggle');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText(/Household Invitation Code/i)).not.toBeInTheDocument();

    // Must not have called /api/registry/claim at all
    expect(
      mockFetch.mock.calls.some(([url]) => String(url).includes('/api/registry/claim'))
    ).toBe(false);

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('displays Gift Link Unavailable and accessible error alert when an explicit token is invalid or expired', async () => {
    mockSearchToken = 'invalid-expired-token';
    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/session') {
        return passcodeSessionResponse();
      }
      if (url === '/api/registry/claim' && options?.method === 'POST') {
        return Promise.resolve({
          ok: false,
          status: 401,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            success: false,
            error: 'This gift link is invalid or has expired.',
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    const { container } = render(<GuestClaimPage />);

    expect(await screen.findByTestId('guest-claim-error')).toHaveTextContent(
      /This gift link is invalid or has expired/i
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'Gift Link Unavailable' })
    ).toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('prunes invalid/expired stored hold tokens on 401/404 and falls back to the neutral empty state', async () => {
    mockSearchToken = null;
    window.localStorage.setItem(
      CLAIM_HUB_STORAGE_KEY,
      JSON.stringify([
        {
          confirmToken: 'expired-stored-token',
          cancelToken: 'expired-cancel-token',
          itemId: 'item-stale',
          createdAt: new Date().toISOString(),
        },
      ])
    );

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/session') {
        return passcodeSessionResponse();
      }
      if (url === '/api/registry/claim' && options?.method === 'POST') {
        const parsed = JSON.parse(String(options.body || '{}')) as Record<string, unknown>;
        if (parsed.action === 'preview' && parsed.hub === true) {
          return Promise.resolve({
            ok: false,
            status: 401,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({
              success: false,
              error: 'This gift link is invalid or has expired.',
            }),
          });
        }
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    render(<GuestClaimPage />);

    expect(await screen.findByTestId('claim-hub-empty-state')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'My Reserved Gifts' })).toBeInTheDocument();
    expect(screen.queryByTestId('guest-claim-error')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(CLAIM_HUB_STORAGE_KEY)).toBeNull();
  });

  it('expands the household invitation code disclosure and loads family reservations after verification', async () => {
    mockSearchToken = null;
    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/session') {
        return passcodeSessionResponse();
      }
      if (url === '/api/registry/validate-code' && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            success: true,
            data: {
              valid: true,
              code: 'SMITH2026',
              guestName: 'The Smith Family',
            },
          }),
        });
      }
      if (url === '/api/registry/claim?hub=1') {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            success: true,
            data: {
              holds: [
                {
                  contributorId: 'hold-family-1',
                  status: 'RESERVED',
                  amount: 180,
                  createdAt: '2026-11-20T12:00:00.000Z',
                  itemId: 'item-kettle',
                  itemName: 'Electric Gooseneck Kettle',
                  itemDescription: 'Matte black pour-over kettle',
                  itemImageUrl: null,
                  itemCategory: 'Kitchen',
                  itemType: 'PHYSICAL',
                  isGroupGift: false,
                  vendorUrl: 'https://retailer.example.com/kettle',
                  paymentHandle: null,
                  paymentHandleType: null,
                  retailerOrderNumber: null,
                  carrier: null,
                  trackingNumber: null,
                  confirmToken: 'tok-family-confirm',
                  cancelToken: 'tok-family-cancel',
                },
              ],
              maxPendingReservations: 5,
              coupleNames: 'Elena & Julian',
              shippingAddress: null,
              selectedContributorId: 'hold-family-1',
              selectedAction: 'confirm',
            },
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    render(<GuestClaimPage />);

    const toggleBtn = await screen.findByTestId('claim-hub-household-lookup-toggle');
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');

    const codeInput = screen.getByLabelText(/Household Invitation Code/i);
    fireEvent.change(codeInput, { target: { value: 'SMITH2026' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify Code' }));

    await waitFor(() => {
      expect(screen.getByText('Electric Gooseneck Kettle')).toBeInTheDocument();
    });
    expect(
      screen.getByRole('heading', { level: 1, name: 'Confirm Your Wedding Gift' })
    ).toBeInTheDocument();
  });

  it('displays vendorUrl, copies shippingAddress, and submits optional order tracking details on physical gift confirmation', async () => {
    const writeTextMock = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    mockSearchToken = 'signed-physical-confirm-789';
    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/session') {
        return passcodeSessionResponse();
      }
      if (url === '/api/registry/claim' && options?.method === 'POST') {
        const parsed = JSON.parse(String(options.body || '{}')) as Record<string, unknown>;
        if (parsed.action === 'preview') {
          return Promise.resolve({
            ok: true,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({
              success: true,
              data: {
                action: 'confirm',
                status: 'RESERVED',
                amount: 220,
                itemId: 'item-phys-9',
                itemName: 'Enameled Cast Iron Dutch Oven',
                itemType: 'PHYSICAL',
                isGroupGift: false,
                vendorUrl: 'https://retailer.example.com/dutch-oven',
                shippingAddress: {
                  recipientName: 'Alex & Taylor',
                  addressLine1: '742 Evergreen Terrace',
                  addressLine2: 'Apt 4B',
                  city: 'Portland',
                  state: 'OR',
                  zip: '97205',
                  country: 'United States',
                  phone: '(555) 234-5678',
                  deliveryNotes: 'Leave on covered porch',
                },
                paymentHandle: null,
                paymentHandleType: null,
              },
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            success: true,
            data: {
              action: 'confirm',
              status: 'CONFIRMED',
              changed: true,
            },
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    render(<GuestClaimPage />);

    expect(await screen.findByText('Enameled Cast Iron Dutch Oven')).toBeInTheDocument();
    expect(screen.getByTestId('claim-vendor-link')).toHaveAttribute(
      'href',
      'https://retailer.example.com/dutch-oven'
    );
    expect(screen.getByTestId('claim-shipping-address-card')).toHaveTextContent(
      '742 Evergreen Terrace'
    );

    fireEvent.click(screen.getByTestId('copy-shipping-address-button'));
    expect(writeTextMock).toHaveBeenCalledWith(expect.stringContaining('742 Evergreen Terrace'));

    fireEvent.change(screen.getByLabelText(/Retailer Order Number/i), {
      target: { value: ' 114-3941689-8772232 ' },
    });
    fireEvent.change(screen.getByLabelText(/Shipping Carrier/i), {
      target: { value: ' UPS ' },
    });
    fireEvent.change(screen.getByLabelText(/Tracking Number/i), {
      target: { value: ' 1Z999AA10123456784 ' },
    });

    fireEvent.click(screen.getByTestId('guest-claim-submit-button'));

    expect(await screen.findByRole('heading', { name: 'Gift Confirmed!' })).toBeInTheDocument();
    const postCall = mockFetch.mock.calls.find(([url, opts]) => {
      if (url !== '/api/registry/claim' || (opts as RequestInit | undefined)?.method !== 'POST') {
        return false;
      }
      const parsed = JSON.parse(String((opts as RequestInit).body || '{}')) as Record<string, unknown>;
      return parsed.action !== 'preview';
    });
    expect(postCall).toBeDefined();
    const submittedBody = JSON.parse(String((postCall![1] as RequestInit).body));
    expect(submittedBody).toEqual({
      token: 'signed-physical-confirm-789',
      retailerOrderNumber: '114-3941689-8772232',
      carrier: 'UPS',
      trackingNumber: '1Z999AA10123456784',
    });
  });

  it('keeps ?token= in the URL on preview failure until Try Again succeeds', async () => {
    mockSearchToken = 'signed-retry-token-999';
    window.history.replaceState({}, '', '/guest/claim?token=signed-retry-token-999&ref=email');
    let previewAttempts = 0;

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/session') {
        return passcodeSessionResponse();
      }
      if (url === '/api/registry/claim' && options?.method === 'POST') {
        previewAttempts += 1;
        if (previewAttempts === 1) {
          return Promise.resolve({
            ok: false,
            status: 503,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({
              success: false,
              error: 'Unable to load your gift reservation right now.',
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            success: true,
            data: {
              holds: [
                {
                  contributorId: 'hold-retry-1',
                  status: 'RESERVED',
                  amount: 150,
                  createdAt: '2026-11-20T12:00:00.000Z',
                  itemId: 'item-retry-1',
                  itemName: 'Cast Iron Skillet',
                  itemDescription: '12-inch seasoned skillet',
                  itemImageUrl: null,
                  itemCategory: 'Kitchen',
                  itemType: 'PHYSICAL',
                  isGroupGift: false,
                  vendorUrl: 'https://retailer.example.com/skillet',
                  paymentHandle: null,
                  paymentHandleType: null,
                  retailerOrderNumber: null,
                  carrier: null,
                  trackingNumber: null,
                  confirmToken: 'signed-retry-token-999',
                  cancelToken: 'signed-retry-cancel-999',
                },
              ],
              maxPendingReservations: 5,
              coupleNames: 'Elena & Julian',
              shippingAddress: null,
              selectedContributorId: 'hold-retry-1',
              selectedAction: 'confirm',
            },
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    render(<GuestClaimPage />);

    expect(await screen.findByTestId('guest-claim-error')).toHaveTextContent(
      'Unable to load your gift reservation right now.'
    );
    expect(window.location.search).toBe('?token=signed-retry-token-999&ref=email');

    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));

    expect(await screen.findByText('Cast Iron Skillet')).toBeInTheDocument();
    expect(window.location.search).toBe('?ref=email');
    expect(window.localStorage.getItem(CLAIM_HUB_STORAGE_KEY)).toContain(
      'signed-retry-token-999'
    );
  });
});
