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
const mockGetCatalogMetadata = jest.fn();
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
    REGISTRY_INITIAL_VISIBLE_ITEMS: 12,
    buildRegistryCapabilities: actualCapabilities.buildRegistryCapabilities,
    resolveRegistryCapabilityQueryNeeds: actualCapabilities.resolveRegistryCapabilityQueryNeeds,
    formatRegistryItemsForViewer: actualGetItems.formatRegistryItemsForViewer,
    registryService: {
      getAllItems: (...args: unknown[]) => mockGetAllItems(...args),
      getExternalRegistries: (...args: unknown[]) => mockGetExternalRegistries(...args),
      getCatalogMetadata: (...args: unknown[]) => mockGetCatalogMetadata(...args),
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

    mockGetCatalogMetadata.mockResolvedValue({
      facets: {
        categories: ['Kitchen', 'Outdoor'],
        minPrice: 25,
        maxPrice: 450,
      },
      hasActivePhysicalItems: true,
      hasActiveFundsOrGroupGifts: true,
    });

    mockGetAllItems.mockResolvedValue({
      items: [sampleItem],
      total: 1,
      page: 1,
      limit: 12,
      totalPages: 1,
    });

    mockGetExternalRegistries.mockResolvedValue([visibleStore]);
  });

  it('hydrates masked items, non-sample stores, facets, capabilities, and guest session for signed-in guests', async () => {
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
      expect.objectContaining({
        page: 1,
        limit: 12,
        includeContributors: false,
      })
    );
    expect(mockGetExternalRegistries).toHaveBeenCalledWith({
      includeHidden: false,
      includeSample: false,
    });
    expect(mockGetCatalogMetadata).toHaveBeenCalledWith({
      excludeGroupGiftingRestricted: false,
      includePhysicalCapabilityCheck: true,
      includeFundsOrGroupGiftsCapabilityCheck: true,
    });
    expect(mockGetActiveCatalogCapabilitiesSummary).not.toHaveBeenCalled();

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
    expect(passedProps?.initialFacets).toEqual({
      categories: ['Kitchen', 'Outdoor'],
      minPrice: 25,
      maxPrice: 450,
    });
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
      expect.objectContaining({ page: 1, limit: 12, includeContributors: true })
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

  it('runs Wave 1 (config + auth) in parallel and Wave 2 (page 1 items + stores + metadata) in parallel', async () => {
    let resolveConfig!: (v: unknown) => void;
    let resolveAdmin!: (v: boolean) => void;
    let resolveGuest!: (v: boolean) => void;
    let resolveInvite!: (v: unknown) => void;

    mockGetAppConfig.mockImplementationOnce(() => new Promise((r) => { resolveConfig = r; }));
    mockIsAdminRequest.mockImplementationOnce(() => new Promise((r) => { resolveAdmin = r; }));
    mockIsGuestRequest.mockImplementationOnce(() => new Promise((r) => { resolveGuest = r; }));
    mockGetGuestInviteSession.mockImplementationOnce(() => new Promise((r) => { resolveInvite = r; }));

    let resolveItems!: (v: unknown) => void;
    let resolveStores!: (v: unknown) => void;
    let resolveMetadata!: (v: unknown) => void;

    mockGetAllItems.mockImplementationOnce(() => new Promise((r) => { resolveItems = r; }));
    mockGetExternalRegistries.mockImplementationOnce(() => new Promise((r) => { resolveStores = r; }));
    mockGetCatalogMetadata.mockImplementationOnce(() => new Promise((r) => { resolveMetadata = r; }));

    const pendingPage = RegistryRoutePage();

    // All 4 Wave 1 promises must be started before any resolves
    expect(mockGetAppConfig).toHaveBeenCalledTimes(1);
    expect(mockIsAdminRequest).toHaveBeenCalledTimes(1);
    expect(mockIsGuestRequest).toHaveBeenCalledTimes(1);
    expect(mockGetGuestInviteSession).toHaveBeenCalledTimes(1);
    expect(mockGetAllItems).not.toHaveBeenCalled();
    expect(mockGetExternalRegistries).not.toHaveBeenCalled();
    expect(mockGetCatalogMetadata).not.toHaveBeenCalled();

    // Resolve Wave 1
    resolveConfig({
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
    resolveAdmin(false);
    resolveGuest(true);
    resolveInvite(null);

    await new Promise((r) => setTimeout(r, 0));

    // All 3 Wave 2 promises must be started in parallel before any resolves
    expect(mockGetAllItems).toHaveBeenCalledTimes(1);
    expect(mockGetExternalRegistries).toHaveBeenCalledTimes(1);
    expect(mockGetCatalogMetadata).toHaveBeenCalledTimes(1);

    resolveItems({ items: [sampleItem], total: 1, page: 1, limit: 12, totalPages: 1 });
    resolveStores([visibleStore]);
    resolveMetadata({
      facets: { categories: ['Kitchen'], minPrice: 100, maxPrice: 450 },
      hasActivePhysicalItems: true,
      hasActiveFundsOrGroupGifts: true,
    });

    const view = await pendingPage;
    render(view);
    expect(screen.getByTestId('registry-page-ssr')).toBeInTheDocument();
  });

  it('skips capability checks when viewer tier or config prevents disclosure and derives hasExternalRegistries from initialStores', async () => {
    mockIsAdminRequest.mockResolvedValue(false);
    mockIsGuestRequest.mockResolvedValue(false);
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockGetExternalRegistries.mockResolvedValue([]);
    mockGetAppConfig.mockResolvedValue({
      modules: { ...DEFAULT_MODULE_CONFIG, registry: true, groupGifting: false },
      registryGiftAccessTier: 'PASSCODE_GUESTS',
      shippingDisclosureTier: 'PASSCODE_GUESTS',
      maxPendingReservations: 5,
      defaultPaymentHandle: null,
      defaultPaymentHandleType: null,
      shippingRecipientName: null,
      shippingAddressLine1: null,
      shippingCity: null,
      shippingState: null,
      shippingZip: null,
      shippingCountry: null,
    });

    const view = await RegistryRoutePage();
    render(view);

    expect(mockGetAllItems).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 12,
        excludeGroupGiftingRestricted: true,
      })
    );
    expect(mockGetCatalogMetadata).toHaveBeenCalledWith({
      excludeGroupGiftingRestricted: true,
      includePhysicalCapabilityCheck: false,
      includeFundsOrGroupGiftsCapabilityCheck: false,
    });
    const passedProps = mockRegistryPageSpy.mock.calls[0]?.[0];
    expect(passedProps?.initialStores).toEqual([]);
    expect(passedProps?.initialCapabilities?.shippingAddress).toBeFalsy();
    expect(passedProps?.initialCapabilities?.defaultPaymentHandle).toBeFalsy();
  });

  it('skips config, auth, and database reads during STATIC_EXPORT builds', async () => {
    const prevStaticExport = process.env.STATIC_EXPORT;
    process.env.STATIC_EXPORT = 'true';
    try {
      const view = await RegistryRoutePage();
      render(view);

      expect(screen.getByTestId('registry-page-ssr')).toBeInTheDocument();
      expect(mockGetAppConfig).not.toHaveBeenCalled();
      expect(mockIsAdminRequest).not.toHaveBeenCalled();
      expect(mockIsGuestRequest).not.toHaveBeenCalled();
      expect(mockGetGuestInviteSession).not.toHaveBeenCalled();
      expect(mockGetAllItems).not.toHaveBeenCalled();
      expect(mockGetExternalRegistries).not.toHaveBeenCalled();
      expect(mockGetCatalogMetadata).not.toHaveBeenCalled();
      expect(mockGetActiveCatalogCapabilitiesSummary).not.toHaveBeenCalled();

      const passedProps = mockRegistryPageSpy.mock.calls[0]?.[0];
      expect(passedProps?.initialItems).toBeUndefined();
      expect(passedProps?.initialFacets).toBeUndefined();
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
