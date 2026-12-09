import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { getAppConfig } from '@/lib/config';
import { DEFAULT_MODULE_CONFIG } from '@/lib/modules';
import { createMockContributor, createMockRegistryItem } from '@/testing/factories/registryFactory';
import type { RegistryPageProps } from '@/features/registry';

const mockRegistryPageSpy = jest.fn((_props?: RegistryPageProps) => (
  <div data-testid="registry-page-ssr">Registry Page</div>
));
const mockGetAllItems = jest.fn();
const mockGetExternalRegistries = jest.fn();
const mockGetActiveCatalogCapabilitiesSummary = jest.fn();

jest.mock('next/navigation', () => ({
  notFound: jest.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

jest.mock('@/core/auth/guest.server', () => ({
  isGuestRequest: jest.fn(),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  getGuestInviteSession: jest.fn(),
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

jest.mock('@/features/registry', () => {
  const actualCapabilities = jest.requireActual('@/features/registry/api/capabilities');
  const actualGetItems = jest.requireActual('@/features/registry/api/get-items');
  return {
    RegistryPage: (props: RegistryPageProps) => mockRegistryPageSpy(props),
    buildRegistryCapabilities: actualCapabilities.buildRegistryCapabilities,
    formatRegistryItemsForViewer: actualGetItems.formatRegistryItemsForViewer,
    registryService: {
      getAllItems: (...args: unknown[]) => mockGetAllItems(...args),
      getExternalRegistries: (...args: unknown[]) => mockGetExternalRegistries(...args),
      getActiveCatalogCapabilitiesSummary: (...args: unknown[]) =>
        mockGetActiveCatalogCapabilitiesSummary(...args),
    },
  };
});

import RegistryRoutePage from '../page';

const mockIsAdminRequest = isAdminRequest as jest.Mock;
const mockIsGuestRequest = isGuestRequest as jest.Mock;
const mockGetGuestInviteSession = getGuestInviteSession as jest.Mock;
const mockGetAppConfig = getAppConfig as jest.Mock;

describe('/registry Server Component SSR hydration', () => {
  const sampleItem = createMockRegistryItem({
    id: 'item-1',
    name: 'Espresso Machine',
    price: 450,
    purchased: true,
    purchaserName: 'Jane Doe',
    contributors: [
      createMockContributor({
        name: 'Jane Doe',
        email: 'jane@example.com',
        amount: 450,
      }),
    ],
  });

  const visibleStore = {
    id: 'store-1',
    name: 'Crate & Barrel',
    provider: 'CRATE_AND_BARREL',
    url: 'https://www.crateandbarrel.com/gift-registry/example',
    isVisible: true,
    isSample: false,
    displayOrder: 0,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.STATIC_EXPORT;

    mockGetAppConfig.mockResolvedValue({
      modules: { ...DEFAULT_MODULE_CONFIG, registry: true, groupGifting: true },
      registryGiftAccessTier: 'PASSCODE_GUESTS',
      shippingDisclosureTier: 'PASSCODE_GUESTS',
      maxPendingReservations: 5,
      defaultPaymentHandle: '@couple-handle',
      defaultPaymentHandleType: 'Venmo',
      shippingRecipientName: 'Alex & Taylor',
      shippingAddressLine1: '123 Main St',
      shippingCity: 'San Francisco',
      shippingState: 'CA',
      shippingZip: '94102',
      shippingCountry: 'US',
    });

    mockGetActiveCatalogCapabilitiesSummary.mockResolvedValue({
      hasActivePhysicalItems: true,
      hasActiveFundsOrGroupGifts: true,
      hasActiveExternalRegistries: true,
    });

    mockGetAllItems.mockResolvedValue({
      items: [sampleItem],
      total: 1,
      page: 1,
      limit: 1000,
      totalPages: 1,
    });

    mockGetExternalRegistries.mockResolvedValue([visibleStore]);
  });

  it('hydrates masked items, non-sample stores, capabilities, and guest session for signed-in guests', async () => {
    mockIsAdminRequest.mockResolvedValue(false);
    mockIsGuestRequest.mockResolvedValue(true);
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'GUEST2026',
      guestName: 'Taylor Smith',
      email: 'taylor@example.com',
    });

    const view = await RegistryRoutePage();
    render(view);

    expect(screen.getByTestId('registry-page-ssr')).toBeInTheDocument();
    expect(mockGetAllItems).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, includeContributors: false })
    );
    expect(mockGetExternalRegistries).toHaveBeenCalledWith({
      includeHidden: false,
      includeSample: false,
    });

    const passedProps = mockRegistryPageSpy.mock.calls[0]?.[0];
    expect(passedProps).toBeDefined();
    expect(passedProps?.initialIsAdmin).toBe(false);
    expect(passedProps?.initialSession).toEqual({
      isVerified: true,
      invitationCode: 'GUEST2026',
      guestName: 'Taylor Smith',
      email: 'taylor@example.com',
      hasPasscodeSession: true,
    });
    expect(passedProps?.initialStores).toEqual([visibleStore]);
    expect(passedProps?.initialCapabilities?.shippingAddress?.addressLine1).toBe('123 Main St');
    expect(passedProps?.initialCapabilities?.defaultPaymentHandle).toBe('@couple-handle');
    expect(typeof passedProps?.initialDataUpdatedAt).toBe('number');

    const paginatedItems = passedProps?.initialItems;
    expect(paginatedItems && !Array.isArray(paginatedItems) ? paginatedItems.items : []).toHaveLength(1);
    const renderedItem =
      paginatedItems && !Array.isArray(paginatedItems) ? paginatedItems.items[0] : undefined;
    expect(renderedItem?.purchaserName).not.toBe('Jane Doe');
    expect(renderedItem?.contributors).toEqual([
      { name: 'Anonymous', amount: 'Anonymous', date: 'Anonymous' },
    ]);
  });

  it('hydrates admin snapshot with contributors and sample stores when caller is admin', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    mockIsGuestRequest.mockResolvedValue(false);
    mockGetGuestInviteSession.mockResolvedValue(null);

    const view = await RegistryRoutePage();
    render(view);

    expect(mockGetAllItems).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, includeContributors: true })
    );
    expect(mockGetExternalRegistries).toHaveBeenCalledWith({
      includeHidden: false,
      includeSample: true,
    });

    const passedProps = mockRegistryPageSpy.mock.calls[0]?.[0];
    expect(passedProps?.initialIsAdmin).toBe(true);
    expect(passedProps?.initialSession).toEqual({
      isVerified: false,
      invitationCode: null,
      guestName: null,
      email: null,
      hasPasscodeSession: false,
    });
  });

  it('skips server auth and database reads during STATIC_EXPORT builds', async () => {
    const prevStaticExport = process.env.STATIC_EXPORT;
    process.env.STATIC_EXPORT = 'true';
    try {
      const view = await RegistryRoutePage();
      render(view);

      expect(screen.getByTestId('registry-page-ssr')).toBeInTheDocument();
      expect(mockIsAdminRequest).not.toHaveBeenCalled();
      expect(mockIsGuestRequest).not.toHaveBeenCalled();
      expect(mockGetGuestInviteSession).not.toHaveBeenCalled();
      expect(mockGetAllItems).not.toHaveBeenCalled();
      expect(mockGetExternalRegistries).not.toHaveBeenCalled();
      expect(mockGetActiveCatalogCapabilitiesSummary).not.toHaveBeenCalled();

      const passedProps = mockRegistryPageSpy.mock.calls[0]?.[0];
      expect(passedProps?.initialItems).toBeUndefined();
      expect(passedProps?.initialSession).toBeUndefined();
      expect(passedProps?.initialIsAdmin).toBeUndefined();
    } finally {
      if (prevStaticExport === undefined) {
        delete process.env.STATIC_EXPORT;
      } else {
        process.env.STATIC_EXPORT = prevStaticExport;
      }
    }
  });
});
