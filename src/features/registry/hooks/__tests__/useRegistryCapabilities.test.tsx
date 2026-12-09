import React from 'react';
import { renderHook, waitFor, act } from '@testing-library/react';
import { apiClient } from '@/lib/apiClient';
import { notifyGuestSessionChanged } from '@/utils/guestSessionEvents';
import { GuestSessionProvider } from '../../context/GuestSessionContext';
import {
  notifyCapabilitiesRefresh,
  useRegistryCapabilities,
} from '../useRegistryCapabilities';
import type { RegistryCapabilitiesData } from '../../types';

jest.mock('@/lib/apiClient', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    delete: jest.fn(),
  },
}));

const mockedApiGet = apiClient.get as jest.Mock;

const sampleCapabilities: RegistryCapabilitiesData = {
  cardCheckoutEnabled: true,
  stripePublishableKey: 'pk_test_12345678901234567890',
  groupGiftingEnabled: true,
  giftAccessTier: 'INVITED_HOUSEHOLDS',
  shippingDisclosureTier: 'INVITED_HOUSEHOLDS',
  maxPendingReservations: 3,
  hasShippingAddress: true,
  defaultPaymentHandle: '@couple-venmo',
  defaultPaymentHandleType: 'Venmo',
  shippingAddress: {
    recipientName: 'Alex & Taylor',
    addressLine1: '123 Main St',
    addressLine2: '',
    city: 'San Francisco',
    state: 'CA',
    zip: '94102',
    country: 'US',
    phone: '',
    deliveryNotes: '',
  },
};

describe('useRegistryCapabilities', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('uses initialCapabilities with zero mount fetches and still refreshes on live events', async () => {
    mockedApiGet.mockResolvedValue({
      ...sampleCapabilities,
      maxPendingReservations: 8,
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <GuestSessionProvider
        initialSession={{
          isVerified: true,
          invitationCode: 'GUEST2026',
          guestName: 'Taylor',
          hasPasscodeSession: true,
        }}
      >
        {children}
      </GuestSessionProvider>
    );

    const { result } = renderHook(
      () => useRegistryCapabilities({ initialCapabilities: sampleCapabilities }),
      { wrapper }
    );

    expect(result.current.isCapabilitiesLoading).toBe(false);
    expect(result.current.giftAccessTier).toBe('INVITED_HOUSEHOLDS');
    expect(result.current.maxPendingReservations).toBe(3);
    expect(result.current.defaultPaymentHandle).toBe('@couple-venmo');
    expect(result.current.shippingAddress?.addressLine1).toBe('123 Main St');

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockedApiGet).not.toHaveBeenCalled();

    act(() => {
      notifyCapabilitiesRefresh();
    });

    await waitFor(() => {
      expect(result.current.maxPendingReservations).toBe(8);
    });
    expect(mockedApiGet).toHaveBeenCalledTimes(1);
    expect(mockedApiGet).toHaveBeenCalledWith('/api/registry/capabilities');
  });

  it('waits for GuestSessionProvider to resolve on client-only mounts and fetches capabilities once', async () => {
    mockedApiGet.mockImplementation(async (url: string) => {
      if (url === '/api/registry/session') {
        return {
          isVerified: true,
          invitationCode: 'GUEST2026',
          guestName: 'Taylor',
          hasPasscodeSession: true,
        };
      }
      if (url === '/api/registry/capabilities') {
        return sampleCapabilities;
      }
      return {};
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <GuestSessionProvider>{children}</GuestSessionProvider>
    );

    const { result } = renderHook(() => useRegistryCapabilities(), { wrapper });

    await waitFor(() => {
      expect(result.current.giftAccessTier).toBe('INVITED_HOUSEHOLDS');
    });

    const capabilityCalls = mockedApiGet.mock.calls.filter(
      ([url]) => url === '/api/registry/capabilities'
    );
    expect(capabilityCalls).toHaveLength(1);

    // Subsequent guest session change triggers a refresh
    act(() => {
      notifyGuestSessionChanged();
    });

    await waitFor(() => {
      const updatedCalls = mockedApiGet.mock.calls.filter(
        ([url]) => url === '/api/registry/capabilities'
      );
      expect(updatedCalls.length).toBeGreaterThanOrEqual(2);
    });
  });
});
