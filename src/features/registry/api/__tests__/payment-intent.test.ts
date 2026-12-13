/** @jest-environment node */

import { POST } from '../payment-intent';
import { registryService } from '../../service';
import { NextRequest } from 'next/server';
import { getAppConfig } from '@/lib/config';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import { getStripeInstance } from '@/lib/stripe';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';

jest.mock('../../service', () => ({
  registryService: {
    getItemById: jest.fn(),
  },
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn().mockResolvedValue(false),
}));

jest.mock('@/core/auth/guest.server', () => ({
  isGuestRequest: jest.fn().mockResolvedValue(true),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  getGuestInviteSession: jest.fn().mockResolvedValue(null),
}));

const mockPaymentIntentsCreate = jest.fn();
const mockPaymentIntentsUpdate = jest.fn();
const mockPaymentIntentsRetrieve = jest.fn();

jest.mock('@/lib/stripe', () => {
  const actual = jest.requireActual('@/lib/stripe');
  return {
    ...actual,
    getStripeInstance: jest.fn(() => ({
      paymentIntents: {
        create: mockPaymentIntentsCreate,
        update: mockPaymentIntentsUpdate,
        retrieve: mockPaymentIntentsRetrieve,
      },
    })),
  };
});

describe('POST /api/registry/payment-intent', () => {
  const mockCashFundItem = {
    id: 'fund-101',
    name: 'Honeymoon Cash Fund',
    price: 1000,
    amountContributed: 200,
    purchased: false,
    isGroupGift: true,
    isSample: false,
    itemType: 'CASH_FUND',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimitsForTesting();
    (isAdminRequest as jest.Mock).mockResolvedValue(false);
    (isGuestRequest as jest.Mock).mockResolvedValue(true);
    (getAppConfig as jest.Mock).mockResolvedValue({
      modules: { registry: true, groupGifting: true },
    });
    (registryService.getItemById as jest.Mock).mockResolvedValue(mockCashFundItem);
    mockPaymentIntentsCreate.mockResolvedValue({
      id: 'pi_test_created_123',
      client_secret: 'pi_test_created_123_secret_abc',
      amount: 10000,
      currency: 'usd',
    });
    mockPaymentIntentsRetrieve.mockResolvedValue({
      id: 'pi_test_existing_456',
      status: 'requires_payment_method',
      client_secret: 'pi_test_existing_456_secret_def',
      metadata: {
        itemId: 'fund-101',
      },
    });
    mockPaymentIntentsUpdate.mockResolvedValue({
      id: 'pi_test_existing_456',
      client_secret: 'pi_test_existing_456_secret_def',
      amount: 10250,
    });
  });

  it('Requirement 1: creates a PaymentIntent with 2.5% standard fee when coverFee=false', async () => {
    const request = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: 'fund-101',
        amount: 100,
        coverFee: false,
        name: 'Alex Guest',
        email: 'alex@example.com',
        message: 'Wishing you the best!',
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);
    const json = await response.json();

    expect(json.clientSecret).toBe('pi_test_created_123_secret_abc');
    expect(json.paymentIntentId).toBe('pi_test_created_123');
    expect(json.amount).toBe(100);
    expect(json.baseAmount).toBe(100);
    expect(json.feeAmount).toBe(0);
    expect(json.netPayout).toBe(97.5);

    expect(mockPaymentIntentsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 10000, // $100 in cents
        currency: 'usd',
        automatic_payment_methods: { enabled: true },
        receipt_email: 'alex@example.com',
        metadata: expect.objectContaining({
          itemId: 'fund-101',
          baseAmount: '100.00',
          coverFee: 'false',
          contributorName: 'Alex Guest',
          contributorEmail: 'alex@example.com',
        }),
      })
    );
  });

  it('omits receipt_email when creating a PaymentIntent without a guest email', async () => {
    const request = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: 'fund-101',
        amount: 100,
        coverFee: false,
        name: 'Alex Guest',
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);

    const createPayload = mockPaymentIntentsCreate.mock.calls[0][0];
    expect(createPayload).not.toHaveProperty('receipt_email');
  });

  it('falls back to inviteRecord.email when a verified guest leaves the email field blank', async () => {
    const { getGuestInviteSession } = jest.requireMock('@/core/auth/guestInviteSession') as {
      getGuestInviteSession: jest.Mock;
    };
    getGuestInviteSession.mockResolvedValueOnce({
      invitationId: 'inv-1',
      code: 'INVITE88',
      guestName: 'Invited Guest',
      email: 'invited.fallback@example.com',
      issuedAt: 1000,
      expiresAt: 9999999999,
      jti: 'jti-1',
    });

    const request = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: 'fund-101',
        amount: 100,
        coverFee: false,
        name: 'Invited Guest',
        email: '',
        code: 'INVITE88',
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);

    expect(mockPaymentIntentsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        receipt_email: 'invited.fallback@example.com',
        metadata: expect.objectContaining({
          contributorEmail: 'invited.fallback@example.com',
          invitationCode: 'INVITE88',
        }),
      })
    );
  });

  it('rejects client-supplied invitation code with HTTP 403 when guest_invite_session is absent or mismatched, while allowing passcode guests without a code', async () => {
    const spoofedRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'fund-101',
          amount: 100,
          coverFee: false,
          name: 'Unverified Card Guest',
          code: 'SPOOFED8',
        }),
      })
    );
    expect(spoofedRes.status).toBe(403);
    expect(mockPaymentIntentsCreate).not.toHaveBeenCalled();

    const { getGuestInviteSession } = jest.requireMock('@/core/auth/guestInviteSession') as {
      getGuestInviteSession: jest.Mock;
    };
    getGuestInviteSession.mockResolvedValueOnce({
      invitationId: 'inv-1',
      code: 'INVITE88',
      guestName: 'Invited Guest',
      email: 'invited@example.com',
      issuedAt: 1000,
      expiresAt: 9999999999,
      jti: 'jti-mismatch',
    });

    const mismatchRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'fund-101',
          amount: 100,
          coverFee: false,
          name: 'Invited Guest',
          code: 'OTHER999',
        }),
      })
    );
    expect(mismatchRes.status).toBe(403);
    expect(mockPaymentIntentsCreate).not.toHaveBeenCalled();

    const passcodeGuestRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'fund-101',
          amount: 100,
          coverFee: false,
          name: 'Passcode Friend',
        }),
      })
    );
    expect(passcodeGuestRes.status).toBe(200);
    const createPayload = mockPaymentIntentsCreate.mock.calls[0][0];
    expect(createPayload.metadata.invitationCode).toBe('');
    expect(createPayload).not.toHaveProperty('receipt_email');
  });

  it('populates receipt_email on PaymentIntent update and clears it when the guest removes their email', async () => {
    // 1. Update with guest email present
    const requestWithEmail = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: 'fund-101',
        amount: 100,
        coverFee: false,
        paymentIntentId: 'pi_test_existing_456',
        clientSecret: 'pi_test_existing_456_secret_def',
        name: 'Alex Guest',
        email: '  alex@example.com  ',
      }),
    });

    const response1 = await POST(requestWithEmail);
    expect(response1.status).toBe(200);
    expect(mockPaymentIntentsUpdate).toHaveBeenCalledWith(
      'pi_test_existing_456',
      expect.objectContaining({
        amount: 10000,
        receipt_email: 'alex@example.com',
        metadata: expect.objectContaining({
          contributorEmail: 'alex@example.com',
        }),
      })
    );

    mockPaymentIntentsUpdate.mockClear();

    // 2. Guest clears email input before paying -> receipt_email removed (set to null)
    const requestClearedEmail = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: 'fund-101',
        amount: 100,
        coverFee: false,
        paymentIntentId: 'pi_test_existing_456',
        clientSecret: 'pi_test_existing_456_secret_def',
        name: 'Alex Guest',
        email: '',
      }),
    });

    const response2 = await POST(requestClearedEmail);
    expect(response2.status).toBe(200);
    expect(mockPaymentIntentsUpdate).toHaveBeenCalledWith(
      'pi_test_existing_456',
      expect.objectContaining({
        amount: 10000,
        receipt_email: null,
        metadata: expect.objectContaining({
          contributorEmail: '',
        }),
      })
    );
  });

  it('Requirement 3: dynamically calculates fee and updates PaymentIntent when user toggles coverFee=true', async () => {
    const request = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: 'fund-101',
        amount: 100,
        coverFee: true,
        paymentIntentId: 'pi_test_existing_456',
        clientSecret: 'pi_test_existing_456_secret_def',
        name: 'Alex Guest',
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);
    const json = await response.json();

    expect(json.paymentIntentId).toBe('pi_test_existing_456');
    expect(json.amount).toBe(102.5);
    expect(json.baseAmount).toBe(100);
    expect(json.feeAmount).toBe(2.5);
    expect(json.netPayout).toBe(100);

    expect(mockPaymentIntentsUpdate).toHaveBeenCalledWith(
      'pi_test_existing_456',
      expect.objectContaining({
        amount: 10250, // $102.50 in cents
        metadata: expect.objectContaining({
          coverFee: 'true',
          feeAmount: '2.50',
          totalChargeAmount: '102.50',
        }),
      })
    );
  });

  it('rejects contribution when amount exceeds remaining balance', async () => {
    const request = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: 'fund-101',
        amount: 900, // Price is 1000, 200 already contributed, remaining is 800
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error).toMatch(/Contribution cannot be greater than the remaining amount/i);
  });

  it('rejects payment intent creation on sample items', async () => {
    (registryService.getItemById as jest.Mock).mockResolvedValueOnce({
      ...mockCashFundItem,
      isSample: true,
    });

    const request = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: 'fund-101',
        amount: 50,
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error).toMatch(/Sample registry items do not accept contributions/i);
  });

  it('rejects when group gifting is disabled and amount is less than full price', async () => {
    (getAppConfig as jest.Mock).mockResolvedValueOnce({
      modules: { registry: true, groupGifting: false },
    });

    const request = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: 'fund-101',
        amount: 50,
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.error).toMatch(/Group gifting is currently disabled/i);
  });

  it('rejects updating an existing PaymentIntent with 403 when clientSecret or metadata.itemId does not match', async () => {
    // Missing clientSecret
    const missingSecretRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'fund-101',
          amount: 50,
          paymentIntentId: 'pi_test_existing_456',
        }),
      })
    );
    expect(missingSecretRes.status).toBe(403);

    // Wrong clientSecret
    const wrongSecretRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'fund-101',
          amount: 50,
          paymentIntentId: 'pi_test_existing_456',
          clientSecret: 'pi_test_existing_456_secret_wrong',
        }),
      })
    );
    expect(wrongSecretRes.status).toBe(403);

    // Mismatched itemId in existingIntent.metadata
    mockPaymentIntentsRetrieve.mockResolvedValueOnce({
      id: 'pi_test_existing_456',
      status: 'requires_payment_method',
      client_secret: 'pi_test_existing_456_secret_def',
      metadata: {
        itemId: 'fund-other-999',
      },
    });
    const wrongItemRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'fund-101',
          amount: 50,
          paymentIntentId: 'pi_test_existing_456',
          clientSecret: 'pi_test_existing_456_secret_def',
        }),
      })
    );
    expect(wrongItemRes.status).toBe(403);
    expect(mockPaymentIntentsUpdate).not.toHaveBeenCalled();
    expect(mockPaymentIntentsCreate).not.toHaveBeenCalled();
  });

  it('stores contributor return address fields in PaymentIntent metadata within Stripe 50-key and 500-char limits', async () => {
    const request = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: 'fund-101',
        amount: 100,
        coverFee: false,
        name: 'Morgan Donor',
        email: 'morgan@example.com',
        message: 'A'.repeat(750),
        addressLine1: '221B Baker Street',
        addressLine2: 'Floor 2',
        city: 'Boston',
        state: 'MA',
        zipCode: '02116',
        country: 'USA',
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);

    const createPayload = mockPaymentIntentsCreate.mock.calls[0][0];
    const metadataKeys = Object.keys(createPayload.metadata);
    expect(metadataKeys.length).toBeLessThanOrEqual(50);
    for (const val of Object.values(createPayload.metadata)) {
      expect(String(val).length).toBeLessThanOrEqual(500);
    }
    expect(createPayload.metadata).toEqual(
      expect.objectContaining({
        addressLine1: '221B Baker Street',
        addressLine2: 'Floor 2',
        city: 'Boston',
        state: 'MA',
        zipCode: '02116',
        country: 'USA',
      })
    );
  });

  it('locks out client IP with HTTP 429 after 5 failed household code or clientSecret checks on payment-intent', async () => {
    for (let i = 1; i <= 5; i += 1) {
      const res = await POST(
        new NextRequest('http://localhost:3000/api/registry/payment-intent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemId: 'fund-101',
            amount: 50,
            paymentIntentId: 'pi_test_existing_456',
            clientSecret: `pi_test_existing_456_secret_bad_${i}`,
          }),
        })
      );
      expect(res.status).toBe(403);
    }

    const sixthRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'fund-101',
          amount: 50,
          name: 'Blocked Caller',
        }),
      })
    );
    expect(sixthRes.status).toBe(429);
  });

  it('rejects unauthenticated callers under PASSCODE_GUESTS and Tier 2 passcode guests under INVITED_HOUSEHOLDS with HTTP 403 before Stripe resolution', async () => {
    (isGuestRequest as jest.Mock).mockResolvedValueOnce(false);
    const unauthRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'fund-101',
          amount: 50,
          name: 'Unauthenticated Caller',
        }),
      })
    );
    expect(unauthRes.status).toBe(403);
    expect(getStripeInstance).not.toHaveBeenCalled();
    expect(mockPaymentIntentsCreate).not.toHaveBeenCalled();

    (getAppConfig as jest.Mock).mockResolvedValueOnce({
      modules: { registry: true, groupGifting: true },
      registryGiftAccessTier: 'INVITED_HOUSEHOLDS',
    });
    (isGuestRequest as jest.Mock).mockResolvedValueOnce(true);

    const tier2Res = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'fund-101',
          amount: 50,
          name: 'Passcode Guest',
        }),
      })
    );
    expect(tier2Res.status).toBe(403);
    expect(getStripeInstance).not.toHaveBeenCalled();
    expect(mockPaymentIntentsCreate).not.toHaveBeenCalled();
  });

  it('validates and serializes unitCount for multi-unit physical group gifts and clears unitCount on custom-amount updates', async () => {
    const physicalGroupItem = {
      id: 'phys-dinnerware-1',
      name: 'Ceramic Dinnerware Set',
      price: 120,
      quantity: 6,
      amountContributed: 240,
      purchased: false,
      isGroupGift: true,
      isSample: false,
      itemType: 'PHYSICAL',
      contributors: [
        { status: 'CONFIRMED', amount: 240, refundedAmount: 0, unitCount: 2 },
      ],
    };
    (registryService.getItemById as jest.Mock).mockResolvedValue(physicalGroupItem);

    // Valid whole-unit request (2 units * $120 = $240, remainingUnits = 4)
    const validRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'phys-dinnerware-1',
          amount: 240,
          unitCount: 2,
          coverFee: false,
          name: 'Jordan Lee',
          email: 'jordan@example.com',
        }),
      })
    );
    expect(validRes.status).toBe(200);
    expect(mockPaymentIntentsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 24000,
        metadata: expect.objectContaining({
          itemId: 'phys-dinnerware-1',
          baseAmount: '240.00',
          unitCount: '2',
        }),
      })
    );

    // Reject unitCount mismatching contribution amount
    const mismatchRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'phys-dinnerware-1',
          amount: 180,
          unitCount: 2,
          coverFee: false,
        }),
      })
    );
    expect(mismatchRes.status).toBe(400);

    // Reject unitCount exceeding remainingUnits (4 remaining, requesting 5)
    const exceedRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'phys-dinnerware-1',
          amount: 600,
          unitCount: 5,
          coverFee: false,
        }),
      })
    );
    expect(exceedRes.status).toBe(400);

    // Updating an existing PaymentIntent from whole units to custom dollar amount clears metadata.unitCount
    mockPaymentIntentsRetrieve.mockResolvedValueOnce({
      id: 'pi_test_existing_456',
      status: 'requires_payment_method',
      client_secret: 'pi_test_existing_456_secret_def',
      metadata: {
        itemId: 'phys-dinnerware-1',
        unitCount: '2',
      },
    });
    const updateCustomRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'phys-dinnerware-1',
          amount: 150,
          coverFee: false,
          paymentIntentId: 'pi_test_existing_456',
          clientSecret: 'pi_test_existing_456_secret_def',
        }),
      })
    );
    expect(updateCustomRes.status).toBe(200);
    expect(mockPaymentIntentsUpdate).toHaveBeenCalledWith(
      'pi_test_existing_456',
      expect.objectContaining({
        amount: 15000,
        metadata: expect.objectContaining({
          unitCount: '',
        }),
      })
    );
  });

  it('rejects unitCount on cash and experience funds with HTTP 400', async () => {
    const cashFundRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'fund-101',
          amount: 100,
          unitCount: 1,
          coverFee: false,
        }),
      })
    );
    expect(cashFundRes.status).toBe(400);
    expect(mockPaymentIntentsCreate).not.toHaveBeenCalled();

    (registryService.getItemById as jest.Mock).mockResolvedValueOnce({
      ...mockCashFundItem,
      id: 'exp-102',
      itemType: 'EXPERIENCE_FUND',
    });
    const expFundRes = await POST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'exp-102',
          amount: 100,
          unitCount: 1,
          coverFee: false,
        }),
      })
    );
    expect(expFundRes.status).toBe(400);
    expect(mockPaymentIntentsCreate).not.toHaveBeenCalled();
  });
});
