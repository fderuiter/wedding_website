import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import RegistryCard from '../RegistryCard';
import RegistryItemCard from '../RegistryItemCard';
import { GuestSessionProvider } from '../../context/GuestSessionContext';
import RegistryItemForm from '../RegistryItemForm';
import { RegistryPreviewTable, type PreviewRegistryItem } from '../RegistryPreviewTable';
import RegistryPage from '../../pages/index';
import { useRegistry } from '../../hooks/useRegistry';
import { apiClient } from '@/lib/apiClient';
import type { RegistryItem } from '../../types';

jest.mock('../../hooks/useRegistry', () => ({
  useRegistry: jest.fn(),
}));

jest.mock('@/lib/apiClient', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));

const basePhysicalGroupItem: RegistryItem = {
  id: 'phys-group-1',
  name: 'KitchenAid Stand Mixer',
  description: 'Artisan Series 5-Quart Stand Mixer',
  price: 349.99,
  quantity: 1,
  amountContributed: 0,
  purchased: false,
  isGroupGift: true,
  isMostWanted: true,
  itemType: 'PHYSICAL',
  category: 'Kitchen',
  displayOrder: 0,
  isSample: false,
  vendorUrl: 'https://example.com/mixer',
  paymentHandleType: 'Venmo',
  paymentHandle: '@couple-venmo',
  image: {
    id: 'img-1',
    url: '/images/placeholder.png',
    altText: 'KitchenAid Stand Mixer',
    isDecorative: false,
    isSample: false,
  },
  contributors: [],
};

const baseCashFundItem: RegistryItem = {
  id: 'fund-cash-1',
  name: 'Honeymoon Fund',
  description: 'Help us celebrate in Italy',
  price: 1500,
  quantity: 1,
  amountContributed: 0,
  purchased: false,
  isGroupGift: true,
  isMostWanted: false,
  itemType: 'CASH_FUND',
  category: 'Funds',
  displayOrder: 1,
  isSample: false,
  paymentHandleType: 'Venmo',
  paymentHandle: '@couple-venmo',
  image: {
    id: 'img-2',
    url: '/images/placeholder.png',
    altText: 'Honeymoon Fund',
    isDecorative: false,
    isSample: false,
  },
  contributors: [],
};

describe('Group Gifting Disabled UI Projection & Admin Warnings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('RegistryCard', () => {
    it('hides group progress bar and renders Claim Gift when groupGiftingEnabled is false', () => {
      render(
        <RegistryCard
          item={basePhysicalGroupItem}
          onClick={jest.fn()}
          groupGiftingEnabled={false}
          defaultPaymentHandleType="Venmo"
          defaultPaymentHandle="@couple-venmo"
        />
      );

      expect(
        screen.getByRole('button', { name: 'Claim Gift: KitchenAid Stand Mixer' })
      ).toHaveTextContent('Claim Gift');
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      expect(screen.queryByText(/Cash Fund/i)).not.toBeInTheDocument();
    });
  });

  describe('RegistryItemCard', () => {
    it('projects physical group gift to Claim This Gift with zero payment handles or QR codes when groupGiftingEnabled is false', () => {
      render(
        <RegistryItemCard
          item={basePhysicalGroupItem}
          onClose={jest.fn()}
          onContribute={jest.fn().mockResolvedValue(undefined)}
          groupGiftingEnabled={false}
          cardCheckoutEnabled={true}
          stripePublishableKey="pk_test_1234567890"
          defaultPaymentHandleType="Venmo"
          defaultPaymentHandle="@couple-venmo"
        />
      );

      expect(screen.getByRole('heading', { name: 'Claim This Gift' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Claim Gift' })).toBeInTheDocument();
      expect(screen.queryByText(/@couple-venmo/i)).not.toBeInTheDocument();
      expect(screen.queryByTestId('payment-qr-code')).not.toBeInTheDocument();
    });

    it('blocks cash fund checkout with an accessible notice and zero payment handles when groupGiftingEnabled is false', () => {
      render(
        <RegistryItemCard
          item={baseCashFundItem}
          onClose={jest.fn()}
          onContribute={jest.fn().mockResolvedValue(undefined)}
          groupGiftingEnabled={false}
          defaultPaymentHandleType="Venmo"
          defaultPaymentHandle="@couple-venmo"
        />
      );

      const notice = screen.getByTestId('group-gifting-disabled-notice');
      expect(notice).toHaveAttribute('role', 'alert');
      expect(notice).toHaveTextContent(/Group Gifting & Cash Funds Disabled/i);
      expect(screen.queryByText(/@couple-venmo/i)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Contributions Unavailable' })).toBeDisabled();
    });

    it('surfaces rejected PaymentIntent errors via FormMessage and LiveStatusRegion and disables submit', async () => {
      (apiClient.post as jest.Mock).mockRejectedValue(
        new Error('Group gifting is currently disabled.')
      );

      render(
        <GuestSessionProvider initialSession={{ isVerified: false, hasPasscodeSession: true }}>
          <RegistryItemCard
            item={{
              ...baseCashFundItem,
              paymentHandle: null,
              paymentHandleType: null,
            }}
            onClose={jest.fn()}
            onContribute={jest.fn().mockResolvedValue(undefined)}
            groupGiftingEnabled={true}
            cardCheckoutEnabled={true}
            stripePublishableKey="pk_test_valid_publishable_key_1234567890"
            defaultPaymentHandleType={null}
            defaultPaymentHandle={null}
          />
        </GuestSessionProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: '$100' }));

      await waitFor(() => {
        expect(screen.getByTestId('registry-modal-status')).toHaveTextContent(
          'Group gifting is currently disabled.'
        );
      });

      expect(screen.getByRole('alert')).toHaveTextContent('Group gifting is currently disabled.');
      expect(screen.getByRole('button', { name: /Submit Contribution/i })).toBeDisabled();
    });
  });

  describe('RegistryItemForm', () => {
    it('shows accessible warning banner with settings link when saving a fund while groupGiftingEnabled is false', () => {
      render(
        <RegistryItemForm
          mode="add"
          initialValues={{ itemType: 'CASH_FUND', name: 'Honeymoon Fund' }}
          onSubmit={jest.fn()}
          groupGiftingEnabled={false}
          cardCheckoutEnabled={false}
        />
      );

      const warning = screen.getByTestId('group-gifting-disabled-form-warning');
      expect(warning).toHaveAttribute('role', 'alert');
      expect(warning).toHaveTextContent(/remain hidden from guests/i);
      expect(screen.getByRole('link', { name: /Site Settings/i })).toHaveAttribute(
        'href',
        '/admin/dashboard/settings'
      );
    });
  });

  describe('RegistryPreviewTable', () => {
    it('shows accessible warning banner naming hidden funds and projected group gifts with settings link', () => {
      const previewItems: PreviewRegistryItem[] = [
        {
          id: 'row-1',
          name: 'Honeymoon Fund',
          price: 1000,
          category: 'Funds',
          description: 'Trip to Italy',
          imageUrl: '',
          vendorUrl: '',
          quantity: 1,
          itemType: 'CASH_FUND',
          isGroupGift: true,
          isMostWanted: false,
          paymentHandleType: 'Venmo',
          paymentHandle: '@couple',
          isValid: true,
          errors: [],
        },
        {
          id: 'row-2',
          name: 'Stand Mixer',
          price: 349.99,
          category: 'Kitchen',
          description: 'KitchenAid',
          imageUrl: '',
          vendorUrl: 'https://example.com/mixer',
          quantity: 1,
          itemType: 'PHYSICAL',
          isGroupGift: true,
          isMostWanted: false,
          paymentHandleType: 'Venmo',
          paymentHandle: '@couple',
          isValid: true,
          errors: [],
        },
      ];

      render(
        <RegistryPreviewTable
          items={previewItems}
          onUpdateItem={jest.fn()}
          onRemoveItem={jest.fn()}
          onImport={jest.fn()}
          isSubmitting={false}
          groupGiftingEnabled={false}
        />
      );

      const warning = screen.getByTestId('preview-table-group-gifting-disabled-warning');
      expect(warning).toHaveAttribute('role', 'alert');
      expect(warning).toHaveTextContent(/Honeymoon Fund/i);
      expect(warning).toHaveTextContent(/Stand Mixer/i);
      expect(screen.getByRole('link', { name: /Site Settings/i })).toHaveAttribute(
        'href',
        '/admin/dashboard/settings'
      );
    });
  });

  describe('RegistryPage sticky filter Funds pill gating', () => {
    const buildRegistryHookState = (overrides: Record<string, unknown> = {}) => ({
      items: [basePhysicalGroupItem],
      externalStores: [],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
      selectedItem: null,
      isModalOpen: false,
      setVisibleItemsCount: jest.fn(),
      isAdmin: false,
      groupGiftingEnabled: false,
      filteredItems: [basePhysicalGroupItem],
      visibleItems: [basePhysicalGroupItem],
      categories: ['Kitchen'],
      minPrice: 0,
      maxPrice: 500,
      categoryFilter: [],
      setCategoryFilter: jest.fn(),
      priceRange: [0, 500] as [number, number],
      setPriceRange: jest.fn(),
      giftTypeFilter: 'ALL' as const,
      setGiftTypeFilter: jest.fn(),
      showGroupGiftsOnly: false,
      setShowGroupGiftsOnly: jest.fn(),
      showAvailableOnly: false,
      setShowAvailableOnly: jest.fn(),
      searchQuery: '',
      setSearchQuery: jest.fn(),
      sortOption: 'default' as const,
      setSortOption: jest.fn(),
      handleClearFilters: jest.fn(),
      handleCardClick: jest.fn(),
      handleCloseModal: jest.fn(),
      handleEdit: jest.fn(),
      handleDelete: jest.fn(),
      handleContribute: jest.fn(),
      ...overrides,
    });

    it('hides Funds pill and gift-type filter group for non-admin guests when groupGiftingEnabled is false', () => {
      (useRegistry as jest.Mock).mockReturnValue(
        buildRegistryHookState({ groupGiftingEnabled: false, isAdmin: false })
      );

      render(<RegistryPage />);

      expect(screen.queryByTestId('gift-type-filter-pills')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Funds' })).not.toBeInTheDocument();
    });

    it('keeps gift-type filter group including Funds visible for admins when groupGiftingEnabled is false', () => {
      (useRegistry as jest.Mock).mockReturnValue(
        buildRegistryHookState({ groupGiftingEnabled: false, isAdmin: true })
      );

      render(<RegistryPage />);

      expect(screen.getByTestId('gift-type-filter-pills')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Funds' })).toBeInTheDocument();
    });

    it('shows gift-type filter group including Funds for guests when groupGiftingEnabled is true', () => {
      (useRegistry as jest.Mock).mockReturnValue(
        buildRegistryHookState({ groupGiftingEnabled: true, isAdmin: false })
      );

      render(<RegistryPage />);

      expect(screen.getByTestId('gift-type-filter-pills')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Funds' })).toBeInTheDocument();
    });
  });
});
