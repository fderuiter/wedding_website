import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor, renderHook, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import RegistryPage from '../index';
import { useRegistry } from '../../hooks/useRegistry';
import { createMockMedia } from '@/testing/factories/mediaFactory';
import { createMockRegistryItem } from '@/testing/factories/registryFactory';

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  prefetch: jest.fn(),
};

const mockSearchParams = new URLSearchParams();

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
  usePathname: () => '/registry',
}));

const mockToastApi = {
  toast: jest.fn(),
  confirm: jest.fn().mockResolvedValue(true),
};

jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => mockToastApi,
  useOptionalToast: () => mockToastApi,
}));

const mockUseShareItem = jest.fn((_item?: unknown) => ({
  handleShare: jest.fn(),
  copied: false,
}));

jest.mock('../../hooks/useShareItem', () => ({
  useShareItem: (item: unknown) => mockUseShareItem(item),
}));

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: (loader: () => Promise<unknown>) => {
    const source = loader.toString();
    if (source.includes('RegistryItemCard')) {
      return function MockDynamicRegistryItemCard(props: {
        item: { id: string; name: string };
        onClose?: () => void;
      }) {
        return (
          <div data-testid="mock-registry-item-modal">
            <h2 id={`registry-item-title-${props.item.id}`}>{props.item.name}</h2>
            <button type="button" onClick={props.onClose}>
              Close Modal
            </button>
          </div>
        );
      };
    }
    return () => null;
  },
}));

describe('RegistryCard memoization on modal open/close', () => {
  const sampleItems = [
    createMockRegistryItem({
      id: 'gift-1',
      name: 'Espresso Machine',
      category: 'Kitchen',
      price: 400,
      isGroupGift: true,
      amountContributed: 150,
      image: createMockMedia({ id: 'img-1', url: '/images/espresso.jpg', altText: 'Espresso Machine' }),
    }),
    createMockRegistryItem({
      id: 'gift-2',
      name: 'Linen Duvet Set',
      category: 'Bedroom',
      price: 220,
      isGroupGift: false,
      amountContributed: 0,
      image: createMockMedia({ id: 'img-2', url: '/images/duvet.jpg', altText: 'Linen Duvet Set' }),
    }),
    createMockRegistryItem({
      id: 'gift-3',
      name: 'Honeymoon Dinner',
      category: 'Experiences',
      itemType: 'EXPERIENCE_FUND',
      price: 180,
      isGroupGift: true,
      amountContributed: 60,
      image: createMockMedia({ id: 'img-3', url: '/images/dinner.jpg', altText: 'Honeymoon Dinner' }),
    }),
  ];

  const initialCapabilities = {
    groupGiftingEnabled: true,
    cardCheckoutEnabled: false,
    stripePublishableKey: null,
    defaultPaymentHandleType: 'VENMO' as const,
    defaultPaymentHandle: '@couple',
    hasShippingAddress: false,
    shippingAddress: null,
    giftAccessTier: 'PASSCODE_GUESTS' as const,
    shippingDisclosureTier: 'POST_CLAIM_ONLY' as const,
    maxPendingReservations: 5,
  };

  afterEach(() => {
    jest.clearAllMocks();
    window.history.replaceState({}, '', '/registry');
  });

  it('triggers zero re-renders of mounted RegistryCard components when opening and closing a gift modal', async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          staleTime: 60_000,
        },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <RegistryPage
          initialItems={sampleItems}
          initialStores={[]}
          initialCapabilities={initialCapabilities}
          initialIsAdmin={false}
          initialSession={{
            isVerified: false,
            hasPasscodeSession: false,
            guestName: null,
            email: null,
          }}
          initialDataUpdatedAt={Date.now()}
        />
      </QueryClientProvider>
    );

    expect(screen.getAllByTestId('registry-card')).toHaveLength(3);
    expect(mockUseShareItem).toHaveBeenCalled();

    // Reset render counter once initial mount is settled
    mockUseShareItem.mockClear();

    // Open gift modal by clicking the first gift's action button
    fireEvent.click(screen.getByRole('button', { name: 'Contribute to Espresso Machine' }));

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
    expect(screen.getByTestId('mock-registry-item-modal')).toBeInTheDocument();

    // Opening the modal must not re-render any mounted RegistryCard
    expect(mockUseShareItem).toHaveBeenCalledTimes(0);

    // Close the modal
    fireEvent.click(screen.getByRole('button', { name: 'Close Modal' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Closing the modal must not re-render any mounted RegistryCard
    expect(mockUseShareItem).toHaveBeenCalledTimes(0);
  });

  it('keeps handleDelete callback identity stable in useRegistry when opening and closing a modal', () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          staleTime: 60_000,
        },
      },
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(
      () =>
        useRegistry({
          initialItems: sampleItems,
          initialStores: [],
          initialCapabilities,
          initialIsAdmin: true,
          initialDataUpdatedAt: Date.now(),
        }),
      { wrapper }
    );

    const initialHandleDelete = result.current.handleDelete;

    act(() => {
      result.current.handleCardClick(sampleItems[0]);
    });
    expect(result.current.selectedItem?.id).toBe('gift-1');
    expect(result.current.handleDelete).toBe(initialHandleDelete);

    act(() => {
      result.current.handleCloseModal();
    });
    expect(result.current.selectedItem).toBeNull();
    expect(result.current.handleDelete).toBe(initialHandleDelete);
  });
});
