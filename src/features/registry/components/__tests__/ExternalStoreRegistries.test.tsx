import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/server';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { checkAdminClient } from '@/core/auth/auth.client';
import { createMockMedia } from '@/testing/factories/mediaFactory';
import {
  createMockExternalRegistry,
  createMockRegistryItem,
} from '@/testing/factories/registryFactory';
import { ExternalStoreRegistriesSection } from '../ExternalStoreRegistriesSection';
import { AdminLinkedStoreRegistries } from '../AdminLinkedStoreRegistries';
import { recordStoredSessionClaimHold } from '../../lib/claimHubStorage';
import AddRegistryItemPage from '../../pages/add-item';
import RegistryPage from '../../pages/index';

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

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );
}

describe('External Store Registries UI & Accessibility', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedCheckAdminClient.mockResolvedValue(false);
    document.documentElement.classList.remove('dark');
  });

  afterEach(() => {
    document.documentElement.classList.remove('dark');
  });

  describe('ExternalStoreRegistriesSection', () => {
    it('renders visible stores sorted by displayOrder with rel="noopener noreferrer" and passes axe in light and dark themes', async () => {
      const stores = [
        createMockExternalRegistry({
          id: 'store-b',
          name: 'Target Registry',
          provider: 'target',
          url: 'https://www.target.com/gift-registry/gift/alex-jordan',
          note: 'Everyday items & smart home',
          displayOrder: 2,
          isVisible: true,
        }),
        createMockExternalRegistry({
          id: 'store-a',
          name: 'Amazon Wedding Registry',
          provider: 'amazon',
          url: 'https://www.amazon.com/wedding/share/alex-jordan',
          note: 'Kitchen essentials & home goods',
          displayOrder: 1,
          isVisible: true,
        }),
        createMockExternalRegistry({
          id: 'store-hidden',
          name: 'Hidden Store',
          provider: 'custom',
          url: 'https://www.example.com/hidden',
          displayOrder: 0,
          isVisible: false,
        }),
        createMockExternalRegistry({
          id: 'store-unsafe',
          name: 'Unsafe Store',
          provider: 'custom',
          url: 'javascript:alert(1)',
          displayOrder: 0,
          isVisible: true,
        }),
      ];

      const { container } = render(
        <main>
          <ExternalStoreRegistriesSection stores={stores} />
        </main>,
      );

      expect(
        screen.getByRole('heading', { name: 'Shop Our Store Registries' }),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'Purchases on our partner store registries update automatically at checkout.',
        ),
      ).toBeInTheDocument();

      expect(screen.queryByText('Hidden Store')).not.toBeInTheDocument();
      expect(screen.queryByText('Unsafe Store')).not.toBeInTheDocument();

      const headings = screen.getAllByRole('heading', { level: 3 });
      expect(headings.map((h) => h.textContent)).toEqual([
        'Amazon Wedding Registry',
        'Target Registry',
      ]);

      const amazonLink = screen.getByRole('link', {
        name: /Shop Registry.*Amazon Wedding Registry/i,
      });
      expect(amazonLink).toHaveAttribute(
        'href',
        'https://www.amazon.com/wedding/share/alex-jordan',
      );
      expect(amazonLink).toHaveAttribute('target', '_blank');
      expect(amazonLink).toHaveAttribute('rel', 'noopener noreferrer');

      expect(await axe(container)).toHaveNoViolations();

      document.documentElement.classList.add('dark');
      expect(await axe(container)).toHaveNoViolations();
    });

    it('hides the directory completely when zero visible valid store links exist', () => {
      const { container, rerender } = render(
        <ExternalStoreRegistriesSection stores={[]} />,
      );
      expect(container).toBeEmptyDOMElement();

      rerender(
        <ExternalStoreRegistriesSection
          stores={[
            createMockExternalRegistry({
              id: 'hidden-only',
              isVisible: false,
            }),
          ]}
        />,
      );
      expect(container).toBeEmptyDOMElement();
    });
  });

  describe('RegistryPage (/registry) filter independence', () => {
    it('renders store registries above the filter bar and keeps them visible regardless of local gift filters or empty local items', async () => {
      const mockItem = createMockRegistryItem({
        id: 'item-kettle',
        name: 'Fellow Stagg Pour-Over Kettle',
        price: 165,
        category: 'Kitchen',
        image: createMockMedia({ id: 'media-kettle' }),
      });
      const mockStore = createMockExternalRegistry({
        id: 'store-cb',
        name: 'Crate & Barrel Registry',
        provider: 'crate_and_barrel',
        url: 'https://www.crateandbarrel.com/gift-registry/couple/r123',
        note: 'Tabletop & glassware',
        displayOrder: 0,
        isVisible: true,
      });

      server.use(
        http.get('*/api/registry/items', () => HttpResponse.json([mockItem])),
        http.get('*/api/registry/stores', () =>
          HttpResponse.json({ stores: [mockStore] }),
        ),
      );

      renderWithProviders(<RegistryPage />);

      const directorySection = await screen.findByTestId(
        'external-store-registries-section',
      );
      const filterNav = screen.getByRole('navigation', {
        name: 'Registry Filters',
      });

      // Directory appears before Registry Filters in DOM order
      expect(
        directorySection.compareDocumentPosition(filterNav) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      expect(await screen.findByText('Fellow Stagg Pour-Over Kettle')).toBeInTheDocument();

      // Filter local items to zero matches
      const searchInput = screen.getByLabelText('Search gifts');
      fireEvent.change(searchInput, {
        target: { value: 'non-existent-item-xyz' },
      });

      expect(
        await screen.findByText(
          'No gifts match the current filters. Try adjusting your search!',
        ),
      ).toBeInTheDocument();

      // Linked store card remains completely unaffected by local filters
      expect(screen.getByText('Crate & Barrel Registry')).toBeInTheDocument();
      expect(screen.getByText('Tabletop & glassware')).toBeInTheDocument();
    });

    it('omits the store directory completely on /registry when zero visible store links exist', async () => {
      server.use(
        http.get('*/api/registry/items', () => HttpResponse.json([])),
        http.get('*/api/registry/stores', () => HttpResponse.json([])),
      );

      renderWithProviders(<RegistryPage />);

      expect(
        await screen.findByText(
          'No gifts have been added to the registry yet. Please check back later!',
        ),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId('external-store-registries-section'),
      ).not.toBeInTheDocument();
    });
  });

  describe('AddRegistryItemPage (/registry/add-item) Store Link workflow', () => {
    it('supports quick presets, blocks unsafe URL schemes, saves Target/Costco URLs without scraping, and passes axe', async () => {
      let scrapeCalled = false;
      let savedStorePayload: Record<string, unknown> | null = null;

      server.use(
        http.post('*/api/registry/scrape', () => {
          scrapeCalled = true;
          return HttpResponse.json(
            { error: 'BLOCKED_BY_VENDOR' },
            { status: 422 },
          );
        }),
        http.get('*/api/registry/items', () => HttpResponse.json([])),
        http.get('*/api/admin/external-registries', () => HttpResponse.json([])),
        http.post('*/api/registry/stores', async ({ request }) => {
          savedStorePayload = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(
            createMockExternalRegistry({
              id: 'store-saved-target',
              ...(savedStorePayload as object),
            }),
            { status: 201 },
          );
        }),
      );

      const { container } = renderWithProviders(<AddRegistryItemPage />);

      const storeLinkTab = screen.getByRole('tab', { name: 'Store Link' });
      fireEvent.click(storeLinkTab);

      expect(
        await screen.findByRole('heading', {
          name: 'Link a Partner Store Registry',
        }),
      ).toBeInTheDocument();

      // Verify accessibility of Store Link panel
      expect(await axe(container)).toHaveNoViolations();

      // Switch preset from Amazon -> Target -> Williams Sonoma -> Target
      const targetPreset = screen.getByTestId('store-preset-target');
      fireEvent.click(targetPreset);
      expect(targetPreset).toHaveAttribute('aria-pressed', 'true');

      const titleInput = screen.getByLabelText('Store Title') as HTMLInputElement;
      expect(titleInput.value).toBe('Target Registry');

      // Reject javascript: URL client-side
      const urlInput = screen.getByLabelText('Registry URL');
      fireEvent.change(urlInput, { target: { value: 'javascript:alert(1)' } });
      fireEvent.click(
        screen.getByRole('button', { name: 'Link Store Registry' }),
      );

      expect(
        await screen.findByText(
          'Enter a valid http:// or https:// store registry URL.',
        ),
      ).toBeInTheDocument();
      expect(savedStorePayload).toBeNull();

      // Save a valid Target registry URL with custom title and note — zero scraping!
      fireEvent.change(titleInput, {
        target: { value: 'Target Home & Baby Registry' },
      });
      fireEvent.change(urlInput, {
        target: {
          value: 'https://www.target.com/gift-registry/gift/alex-and-jordan',
        },
      });
      fireEvent.change(screen.getByLabelText('Guest Note (Optional)'), {
        target: { value: 'Everyday essentials & patio' },
      });

      fireEvent.click(
        screen.getByRole('button', { name: 'Link Store Registry' }),
      );

      await waitFor(() => {
        expect(savedStorePayload).toEqual({
          name: 'Target Home & Baby Registry',
          provider: 'target',
          url: 'https://www.target.com/gift-registry/gift/alex-and-jordan',
          note: 'Everyday essentials & patio',
          isVisible: true,
        });
      });
      expect(scrapeCalled).toBe(false);
      expect(screen.queryByText(/BLOCKED_BY_VENDOR/i)).not.toBeInTheDocument();
      expect(mockPush).toHaveBeenCalledWith('/admin/dashboard/registry');
    });
  });

  describe('AdminLinkedStoreRegistries CRUD, reorder & visibility', () => {
    it('allows creating, editing, reordering, toggling visibility, and deleting store registries and passes axe', async () => {
      const onCreateStore = jest.fn().mockResolvedValue({});
      const onUpdateStore = jest.fn().mockResolvedValue({});
      const onDeleteStore = jest.fn().mockResolvedValue({});
      const onReorderStores = jest.fn().mockResolvedValue({});

      const stores = [
        createMockExternalRegistry({
          id: 'store-1',
          name: 'Amazon Wedding Registry',
          provider: 'amazon',
          url: 'https://www.amazon.com/wedding/share/couple',
          note: 'Kitchen essentials',
          displayOrder: 0,
          isVisible: true,
        }),
        createMockExternalRegistry({
          id: 'store-2',
          name: 'Williams Sonoma Registry',
          provider: 'williams_sonoma',
          url: 'https://www.williams-sonoma.com/registry/couple',
          note: 'Cookware & linens',
          displayOrder: 1,
          isVisible: true,
        }),
      ];

      const { container } = renderWithProviders(
        <main>
          <AdminLinkedStoreRegistries
            stores={stores}
            onCreateStore={onCreateStore}
            onUpdateStore={onUpdateStore}
            onDeleteStore={onDeleteStore}
            onReorderStores={onReorderStores}
          />
        </main>,
      );

      expect(await axe(container)).toHaveNoViolations();
      document.documentElement.classList.add('dark');
      expect(await axe(container)).toHaveNoViolations();
      document.documentElement.classList.remove('dark');

      // Reorder: Move first store down
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Move Amazon Wedding Registry down',
        }),
      );
      await waitFor(() => {
        expect(onReorderStores).toHaveBeenCalledWith(['store-2', 'store-1']);
      });

      // Toggle visibility
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Hide store registry: Amazon Wedding Registry',
        }),
      );
      await waitFor(() => {
        expect(onUpdateStore).toHaveBeenCalledWith('store-1', {
          isVisible: false,
        });
      });

      // Edit store registry via modal
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Edit store registry: Williams Sonoma Registry',
        }),
      );
      const editDialog = await screen.findByRole('dialog', {
        name: 'Edit Store Registry',
      });
      const editNoteInput = within(editDialog).getByLabelText(
        'Guest Note (Optional)',
      );
      fireEvent.change(editNoteInput, {
        target: { value: 'Updated cookware note' },
      });
      fireEvent.click(
        within(editDialog).getByRole('button', { name: 'Save Changes' }),
      );
      await waitFor(() => {
        expect(onUpdateStore).toHaveBeenCalledWith(
          'store-2',
          expect.objectContaining({
            name: 'Williams Sonoma Registry',
            note: 'Updated cookware note',
          }),
        );
      });

      // Delete store registry via confirmation dialog
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Delete store registry: Amazon Wedding Registry',
        }),
      );
      const confirmBtn = await screen.findByRole('button', { name: /confirm/i });
      fireEvent.click(confirmBtn);
      await waitFor(() => {
        expect(onDeleteStore).toHaveBeenCalledWith('store-1');
      });
    });

    it('prompts discard confirmation when pressing Escape on a dirty modal (WCAG 2.2 SC 3.3.4)', async () => {
      const onCreateStore = jest.fn().mockResolvedValue({});
      renderWithProviders(
        <main>
          <AdminLinkedStoreRegistries stores={[]} onCreateStore={onCreateStore} />
        </main>,
      );

      fireEvent.click(
        screen.getByRole('button', { name: /Link Store Registry/i }),
      );
      const createDialog = await screen.findByRole('dialog', {
        name: 'Link Store Registry',
      });
      const urlInput = within(createDialog).getByLabelText('Registry URL');
      fireEvent.change(urlInput, {
        target: { value: 'www.amazon.com/wedding/share/unsaved-draft' },
      });

      fireEvent.keyDown(document, { key: 'Escape' });

      expect(
        await screen.findByText(
          'You have unsaved changes. Are you sure you want to discard them?',
        ),
      ).toBeInTheDocument();
      // Dialog stays open while confirmation is pending
      expect(
        screen.getByRole('dialog', { name: 'Link Store Registry' }),
      ).toBeInTheDocument();
    });
  });

  describe('Sample store locks, store-only /registry layout, and Store Link handoff', () => {
    it('renders Sample badge and disables outbound navigation on sample store cards', async () => {
      const stores = [
        createMockExternalRegistry({
          id: 'sample-store-1',
          name: 'Amazon Wedding Registry',
          provider: 'amazon',
          url: 'https://www.amazon.com/wedding/share/alex-and-taylor',
          note: 'Kitchen essentials & home goods',
          isVisible: true,
          isSample: true,
        }),
      ];

      const { container } = render(
        <main>
          <ExternalStoreRegistriesSection stores={stores} />
        </main>,
      );

      expect(screen.getByTestId('sample-store-badge')).toHaveTextContent('Sample');
      const lockedBtn = screen.getByTestId('external-store-locked-sample-store-1');
      expect(lockedBtn).toBeDisabled();
      expect(lockedBtn).toHaveAttribute('aria-disabled', 'true');
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('hides filters and EmptyState on store-only /registry and shows copyable shipping card', async () => {
      const writeText = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      const mockStore = createMockExternalRegistry({
        id: 'store-only-1',
        name: 'Amazon Wedding Registry',
        provider: 'amazon',
        url: 'https://www.amazon.com/wedding/share/couple',
        note: 'Kitchen essentials',
        isVisible: true,
        isSample: false,
      });

      server.use(
        http.get('*/api/registry/items', () => HttpResponse.json([])),
        http.get('*/api/registry/stores', () =>
          HttpResponse.json({ stores: [mockStore] }),
        ),
        http.get('*/api/registry/capabilities', () =>
          HttpResponse.json({
            success: true,
            data: {
              cardCheckoutEnabled: true,
              stripePublishableKey: null,
              giftAccessTier: 'PASSCODE_GUESTS',
              shippingDisclosureTier: 'PASSCODE_GUESTS',
              maxPendingReservations: 5,
              hasShippingAddress: true,
              shippingAddress: {
                recipientName: 'Jane & John Doe',
                addressLine1: '412 Nicollet Mall',
                addressLine2: 'Apt 8B',
                city: 'Minneapolis',
                state: 'MN',
                zip: '55401',
                country: 'United States',
                phone: '',
                deliveryNotes: 'Lobby concierge accepts packages daily.',
              },
            },
          }),
        ),
      );

      renderWithProviders(<RegistryPage />);

      expect(
        await screen.findByTestId('external-store-registries-section'),
      ).toBeInTheDocument();
      expect(
        await screen.findByTestId('store-only-shipping-card'),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('navigation', { name: 'Registry Filters' }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(/No gifts have been added/i),
      ).not.toBeInTheDocument();
      expect(
        screen.getByTestId('store-only-shipping-address-text'),
      ).toHaveTextContent('Jane & John Doe · 412 Nicollet Mall, Apt 8B, Minneapolis, MN 55401');

      const copyBtn = screen.getByTestId('store-only-copy-address-button');
      fireEvent.click(copyBtn);
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(
          expect.stringContaining('412 Nicollet Mall'),
        );
      });
      expect(copyBtn).toHaveTextContent('Copied!');
    });

    it('opens SessionRecoveryModal on store-only /registry for unverified INVITED_HOUSEHOLDS sessions and suppresses POST_CLAIM_ONLY notice', async () => {
      const mockStore = createMockExternalRegistry({
        id: 'store-only-2',
        name: 'Target Registry',
        provider: 'target',
        url: 'https://www.target.com/gift-registry/gift/couple',
        isVisible: true,
        isSample: false,
      });

      server.use(
        http.get('*/api/registry/items', () => HttpResponse.json([])),
        http.get('*/api/registry/stores', () =>
          HttpResponse.json({ stores: [mockStore] }),
        ),
        http.get('*/api/registry/capabilities', () =>
          HttpResponse.json({
            success: true,
            data: {
              cardCheckoutEnabled: true,
              stripePublishableKey: null,
              giftAccessTier: 'INVITED_HOUSEHOLDS',
              shippingDisclosureTier: 'INVITED_HOUSEHOLDS',
              maxPendingReservations: 5,
              hasShippingAddress: true,
            },
          }),
        ),
      );

      const { unmount } = renderWithProviders(<RegistryPage />);

      const verifyBtn = await screen.findByTestId(
        'store-only-verify-household-button',
      );
      fireEvent.click(verifyBtn);
      expect(
        await screen.findByRole('dialog', { name: 'Verify Invitation Code' }),
      ).toBeInTheDocument();
      unmount();

      // POST_CLAIM_ONLY with items.length === 0 suppresses registry-page-shipping-disclosure-notice
      recordStoredSessionClaimHold({
        confirmToken: 'confirm-token-1',
        cancelToken: 'cancel-token-1',
        itemId: 'item-1',
      });
      server.use(
        http.get('*/api/registry/capabilities', () =>
          HttpResponse.json({
            success: true,
            data: {
              cardCheckoutEnabled: true,
              stripePublishableKey: null,
              giftAccessTier: 'PASSCODE_GUESTS',
              shippingDisclosureTier: 'POST_CLAIM_ONLY',
              maxPendingReservations: 5,
              hasShippingAddress: true,
            },
          }),
        ),
      );

      renderWithProviders(<RegistryPage />);
      await screen.findByTestId('external-store-registries-section');
      expect(
        screen.queryByTestId('registry-page-shipping-disclosure-notice'),
      ).not.toBeInTheDocument();
      expect(
        await screen.findByTestId('open-claim-hub-button'),
      ).toHaveTextContent('My Reserved Gifts');
      window.sessionStorage.clear();
    });

    it('offers Switch to Store Link handoff, focuses first invalid control, persists drafts across tabs, and normalizes bare domains', async () => {
      window.sessionStorage.clear();
      let savedPayload: Record<string, unknown> | null = null;

      server.use(
        http.get('*/api/registry/items', () => HttpResponse.json([])),
        http.get('*/api/admin/external-registries', () => HttpResponse.json([])),
        http.post('*/api/registry/stores', async ({ request }) => {
          savedPayload = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(
            createMockExternalRegistry({
              id: 'store-normalized',
              ...(savedPayload as object),
            }),
            { status: 201 },
          );
        }),
      );

      renderWithProviders(<AddRegistryItemPage />);

      // Paste store share link into Single Item scraper
      const scrapeInput = screen.getByLabelText(/Import from Product URL/i);
      fireEvent.change(scrapeInput, {
        target: { value: 'www.amazon.com/wedding/share/couple' },
      });

      const handoffBtn = await screen.findByTestId('switch-to-store-link-button');
      fireEvent.click(handoffBtn);

      const urlInput = (await screen.findByLabelText(
        'Registry URL',
      )) as HTMLInputElement;
      expect(urlInput.value).toBe('https://www.amazon.com/wedding/share/couple');

      // Switch to Batch URLs tab and back — draft persists
      const noteInput = screen.getByLabelText('Guest Note (Optional)');
      fireEvent.change(noteInput, { target: { value: 'Persisted draft note' } });
      fireEvent.click(screen.getByRole('tab', { name: 'Batch URLs' }));

      // Batch URL scraper also offers Switch to Store Link for store URLs
      const batchTextarea = screen.getByLabelText('Product URLs textarea');
      fireEvent.change(batchTextarea, {
        target: { value: 'www.target.com/gift-registry/gift/couple' },
      });
      expect(
        await screen.findByTestId('batch-switch-to-store-link-button'),
      ).toBeInTheDocument();

      // Return to Store Link tab and verify persisted note survived
      fireEvent.click(screen.getByRole('tab', { name: 'Store Link' }));
      expect(
        (await screen.findByLabelText('Guest Note (Optional)') as HTMLTextAreaElement)
          .value,
      ).toBe('Persisted draft note');

      // Invalid submit focuses first invalid control (Store Title) without role="alert"
      const titleInput = screen.getByLabelText('Store Title');
      fireEvent.change(titleInput, { target: { value: '' } });
      fireEvent.click(
        screen.getByRole('button', { name: 'Link Store Registry' }),
      );
      await waitFor(() => {
        expect(document.activeElement).toBe(titleInput);
      });
      expect(screen.getByText('Store title is required.')).not.toHaveAttribute(
        'role',
        'alert',
      );

      // Bare domain normalizes to https:// on submit
      fireEvent.change(titleInput, { target: { value: 'Amazon Wedding Registry' } });
      fireEvent.change(screen.getByLabelText('Registry URL'), {
        target: { value: 'www.amazon.com/wedding/share/couple' },
      });
      fireEvent.click(
        screen.getByRole('button', { name: 'Link Store Registry' }),
      );

      await waitFor(() => {
        expect(savedPayload).toMatchObject({
          name: 'Amazon Wedding Registry',
          url: 'https://www.amazon.com/wedding/share/couple',
          note: 'Persisted draft note',
        });
      });
    });

    it('renders copyable shipping card on hybrid /registry under PASSCODE_GUESTS with a single open-claim-hub-button', async () => {
      window.sessionStorage.clear();
      recordStoredSessionClaimHold({
        confirmToken: 'hybrid-confirm-1',
        cancelToken: 'hybrid-cancel-1',
        itemId: 'hybrid-fund-1',
      });

      const writeText = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      const mockStore = createMockExternalRegistry({
        id: 'hybrid-store-1',
        name: 'Crate & Barrel',
        provider: 'crate_and_barrel',
        url: 'https://www.crateandbarrel.com/gift-registry/couple/r123456',
        note: 'Tableware & serving pieces',
        isVisible: true,
        isSample: false,
      });

      const mockCashFund = createMockRegistryItem({
        id: 'hybrid-fund-1',
        name: 'Honeymoon Fund',
        category: 'Honeymoon',
        price: 1500,
        itemType: 'CASH_FUND',
        isGroupGift: true,
        vendorUrl: null,
      });

      server.use(
        http.get('*/api/registry/items', () => HttpResponse.json([mockCashFund])),
        http.get('*/api/registry/stores', () =>
          HttpResponse.json({ stores: [mockStore] }),
        ),
        http.get('*/api/registry/capabilities', () =>
          HttpResponse.json({
            success: true,
            data: {
              cardCheckoutEnabled: true,
              stripePublishableKey: null,
              giftAccessTier: 'PASSCODE_GUESTS',
              shippingDisclosureTier: 'PASSCODE_GUESTS',
              maxPendingReservations: 5,
              hasShippingAddress: true,
              shippingAddress: {
                recipientName: 'Jane & John Doe',
                addressLine1: '412 Nicollet Mall',
                addressLine2: 'Apt 8B',
                city: 'Minneapolis',
                state: 'MN',
                zip: '55401',
                country: 'United States',
                phone: '',
                deliveryNotes: 'Lobby concierge accepts packages daily.',
              },
            },
          }),
        ),
      );

      renderWithProviders(<RegistryPage />);

      expect(
        await screen.findByTestId('external-store-registries-section'),
      ).toBeInTheDocument();
      expect(
        await screen.findByTestId('store-only-shipping-card'),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('navigation', { name: 'Registry Filters' }),
      ).toBeInTheDocument();
      expect(screen.getByText('Honeymoon Fund')).toBeInTheDocument();
      expect(
        screen.queryByTestId('registry-page-shipping-disclosure-notice'),
      ).not.toBeInTheDocument();

      // Only the filter bar renders open-claim-hub-button on hybrid registries
      expect(screen.getAllByTestId('open-claim-hub-button')).toHaveLength(1);

      const copyBtn = screen.getByTestId('store-only-copy-address-button');
      fireEvent.click(copyBtn);
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(
          expect.stringContaining('412 Nicollet Mall'),
        );
      });
      expect(copyBtn).toHaveTextContent('Copied!');

      window.sessionStorage.clear();
    });

    it('renders verify shipping card without duplicate disclosure notice or claim hub link on hybrid /registry under INVITED_HOUSEHOLDS', async () => {
      window.sessionStorage.clear();
      recordStoredSessionClaimHold({
        confirmToken: 'hybrid-confirm-2',
        cancelToken: 'hybrid-cancel-2',
        itemId: 'hybrid-fund-2',
      });

      const mockStore = createMockExternalRegistry({
        id: 'hybrid-store-2',
        name: 'Amazon Wedding Registry',
        provider: 'amazon',
        url: 'https://www.amazon.com/wedding/share/couple',
        isVisible: true,
        isSample: false,
      });

      const mockCashFund = createMockRegistryItem({
        id: 'hybrid-fund-2',
        name: 'Date Night Fund',
        category: 'Experiences',
        price: 300,
        itemType: 'CASH_FUND',
        isGroupGift: true,
        vendorUrl: null,
      });

      server.use(
        http.get('*/api/registry/items', () => HttpResponse.json([mockCashFund])),
        http.get('*/api/registry/stores', () =>
          HttpResponse.json({ stores: [mockStore] }),
        ),
        http.get('*/api/registry/capabilities', () =>
          HttpResponse.json({
            success: true,
            data: {
              cardCheckoutEnabled: true,
              stripePublishableKey: null,
              giftAccessTier: 'INVITED_HOUSEHOLDS',
              shippingDisclosureTier: 'INVITED_HOUSEHOLDS',
              maxPendingReservations: 5,
              hasShippingAddress: true,
            },
          }),
        ),
      );

      renderWithProviders(<RegistryPage />);

      expect(
        await screen.findByTestId('store-only-shipping-verify-card'),
      ).toBeInTheDocument();
      expect(
        screen.getByTestId('store-only-verify-household-button'),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId('registry-page-shipping-disclosure-notice'),
      ).not.toBeInTheDocument();
      expect(screen.getAllByTestId('open-claim-hub-button')).toHaveLength(1);

      window.sessionStorage.clear();
    });

    it('hides shipping card and page disclosure notice on hybrid cash-fund-only /registry under POST_CLAIM_ONLY, and omits orphan card for hidden/invalid stores', async () => {
      window.sessionStorage.clear();

      const mockStore = createMockExternalRegistry({
        id: 'hybrid-store-3',
        name: 'Target Registry',
        provider: 'target',
        url: 'https://www.target.com/gift-registry/gift/couple',
        isVisible: true,
        isSample: false,
      });

      const mockCashFund = createMockRegistryItem({
        id: 'hybrid-fund-3',
        name: 'Honeymoon Fund',
        category: 'Honeymoon',
        price: 1000,
        itemType: 'CASH_FUND',
        isGroupGift: true,
        vendorUrl: null,
      });

      server.use(
        http.get('*/api/registry/items', () => HttpResponse.json([mockCashFund])),
        http.get('*/api/registry/stores', () =>
          HttpResponse.json({ stores: [mockStore] }),
        ),
        http.get('*/api/registry/capabilities', () =>
          HttpResponse.json({
            success: true,
            data: {
              cardCheckoutEnabled: true,
              stripePublishableKey: null,
              giftAccessTier: 'PASSCODE_GUESTS',
              shippingDisclosureTier: 'POST_CLAIM_ONLY',
              maxPendingReservations: 5,
              hasShippingAddress: true,
            },
          }),
        ),
      );

      const { unmount } = renderWithProviders(<RegistryPage />);

      expect(
        await screen.findByTestId('external-store-registries-section'),
      ).toBeInTheDocument();
      expect(screen.getByText('Honeymoon Fund')).toBeInTheDocument();
      expect(
        screen.queryByTestId('store-only-shipping-card'),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId('store-only-shipping-verify-card'),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId('store-only-shipping-signin-card'),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId('registry-page-shipping-disclosure-notice'),
      ).not.toBeInTheDocument();
      unmount();

      // Hidden or invalid-URL stores must not render an orphan shipping card
      const hiddenStore = createMockExternalRegistry({
        id: 'hidden-store',
        name: 'Hidden Store',
        provider: 'custom',
        url: 'https://example.com/hidden',
        isVisible: false,
        isSample: false,
      });
      const invalidUrlStore = createMockExternalRegistry({
        id: 'invalid-store',
        name: 'Invalid Store',
        provider: 'custom',
        url: 'javascript:alert(1)',
        isVisible: true,
        isSample: false,
      });

      server.use(
        http.get('*/api/registry/items', () => HttpResponse.json([mockCashFund])),
        http.get('*/api/registry/stores', () =>
          HttpResponse.json({ stores: [hiddenStore, invalidUrlStore] }),
        ),
        http.get('*/api/registry/capabilities', () =>
          HttpResponse.json({
            success: true,
            data: {
              cardCheckoutEnabled: true,
              stripePublishableKey: null,
              giftAccessTier: 'PASSCODE_GUESTS',
              shippingDisclosureTier: 'PASSCODE_GUESTS',
              maxPendingReservations: 5,
              hasShippingAddress: true,
              shippingAddress: {
                recipientName: 'Jane & John Doe',
                addressLine1: '412 Nicollet Mall',
                addressLine2: '',
                city: 'Minneapolis',
                state: 'MN',
                zip: '55401',
                country: 'United States',
                phone: '',
                deliveryNotes: '',
              },
            },
          }),
        ),
      );

      renderWithProviders(<RegistryPage />);

      expect(await screen.findByText('Honeymoon Fund')).toBeInTheDocument();
      expect(
        screen.queryByTestId('external-store-registries-section'),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId('store-only-shipping-card'),
      ).not.toBeInTheDocument();
    });
  });
});
