/** @jest-environment node */

import { NextRequest } from 'next/server';
import { GET as getCapabilities } from '../capabilities';
import { GET as getItems } from '../get-items';
import { GET as getItemById } from '../item-by-id';
import { POST as contributeToRegistry } from '../contribute';
import { POST as createPaymentIntent } from '../payment-intent';
import { registryService } from '../../service';
import { getAppConfig } from '@/lib/config';
import { isAdminRequest } from '@/core/auth/auth.server';

jest.mock('../../service', () => ({
  registryService: {
    getAllItems: jest.fn(),
    getItemLookups: jest.fn(),
    getItemById: jest.fn(),
    contributeToItem: jest.fn(),
    getActiveCatalogCapabilitiesSummary: jest.fn().mockResolvedValue({
      hasActivePhysicalItems: true,
      hasActiveFundsOrGroupGifts: true,
    }),
  },
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

jest.mock('@/core/auth/guest.server', () => ({
  isGuestRequest: jest.fn().mockResolvedValue(true),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  getGuestInviteSession: jest.fn().mockResolvedValue(null),
}));

const mockPaymentIntentsCreate = jest.fn();
jest.mock('@/lib/stripe', () => {
  const actual = jest.requireActual('@/lib/stripe');
  return {
    ...actual,
    getStripeInstance: jest.fn(() => ({
      paymentIntents: {
        create: mockPaymentIntentsCreate,
      },
    })),
  };
});

describe('Group Gifting Disabled Runtime Projection & Checkout Guardrails', () => {
  const cashFundItem = {
    id: 'fund-cash-1',
    name: 'Honeymoon Fund',
    price: 1000,
    quantity: 1,
    amountContributed: 0,
    purchased: false,
    isGroupGift: true,
    isSample: false,
    itemType: 'CASH_FUND',
    category: 'Funds',
    paymentHandleType: 'Venmo',
    paymentHandle: '@couple-venmo',
    contributors: [],
  };

  const experienceFundItem = {
    ...cashFundItem,
    id: 'fund-exp-1',
    name: 'Cooking Class',
    itemType: 'EXPERIENCE_FUND',
  };

  const physicalGroupGiftWhole = {
    id: 'phys-group-whole',
    name: 'KitchenAid Stand Mixer',
    price: 300,
    quantity: 1,
    amountContributed: 0,
    purchased: false,
    isGroupGift: true,
    isSample: false,
    itemType: 'PHYSICAL',
    category: 'Kitchen',
    paymentHandleType: 'Venmo',
    paymentHandle: '@couple-venmo',
    contributors: [],
  };

  const physicalGroupGiftPartial = {
    ...physicalGroupGiftWhole,
    id: 'phys-group-partial',
    name: 'Espresso Machine',
    amountContributed: 75,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (getAppConfig as jest.Mock).mockResolvedValue({
      modules: { registry: true, groupGifting: false },
      defaultPaymentHandleType: 'Venmo',
      defaultPaymentHandle: '@site-default-handle',
      giftAccessTier: 'PUBLIC',
      shippingDisclosureTier: 'PASSCODE_GUESTS',
    });
    (isAdminRequest as jest.Mock).mockResolvedValue(false);
    mockPaymentIntentsCreate.mockResolvedValue({
      id: 'pi_test_whole_unit',
      client_secret: 'pi_test_whole_unit_secret',
    });
  });

  describe('GET /api/registry/capabilities', () => {
    it('returns groupGiftingEnabled=false and omits defaultPaymentHandle for non-admin callers', async () => {
      const req = new NextRequest('http://localhost:3000/api/registry/capabilities');
      const res = await getCapabilities(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.groupGiftingEnabled).toBe(false);
      expect(body.data.defaultPaymentHandle).toBeUndefined();
      expect(body.data.defaultPaymentHandleType).toBeUndefined();
    });

    it('still exposes defaultPaymentHandle for admin callers when groupGifting is false', async () => {
      (isAdminRequest as jest.Mock).mockResolvedValue(true);
      const req = new NextRequest('http://localhost:3000/api/registry/capabilities');
      const res = await getCapabilities(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.groupGiftingEnabled).toBe(false);
      expect(body.data.defaultPaymentHandle).toBe('@site-default-handle');
      expect(body.data.defaultPaymentHandleType).toBe('Venmo');
    });
  });

  describe('GET /api/registry/items', () => {
    it('filters funds and fractional group gifts and projects eligible physical items for guests', async () => {
      (registryService.getAllItems as jest.Mock).mockResolvedValue({
        items: [cashFundItem, experienceFundItem, physicalGroupGiftPartial, physicalGroupGiftWhole],
        total: 4,
        page: 1,
        limit: 20,
        totalPages: 1,
      });

      const req = new NextRequest('http://localhost:3000/api/registry/items');
      const res = await getItems(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      const payload = body.data ?? body;

      expect(payload.items).toHaveLength(1);
      expect(payload.items[0].id).toBe('phys-group-whole');
      expect(payload.items[0].isGroupGift).toBe(false);
      expect(payload.items[0].paymentHandle).toBeNull();
      expect(payload.items[0].paymentHandleType).toBeNull();
      expect(payload.total).toBe(1);
      expect(payload.totalPages).toBe(1);
    });

    it('preserves all stored items unchanged for admin callers', async () => {
      (isAdminRequest as jest.Mock).mockResolvedValue(true);
      (registryService.getAllItems as jest.Mock).mockResolvedValue({
        items: [cashFundItem, physicalGroupGiftWhole],
        total: 2,
        page: 1,
        limit: 20,
        totalPages: 1,
      });

      const req = new NextRequest('http://localhost:3000/api/registry/items');
      const res = await getItems(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      const payload = body.data ?? body;
      expect(payload.items).toHaveLength(2);
      expect(payload.items[0].itemType).toBe('CASH_FUND');
      expect(payload.items[1].isGroupGift).toBe(true);
    });

    it('uses getItemLookups with excludeGroupGiftingRestricted=true for non-admin mode=lookup when groupGifting is disabled', async () => {
      (registryService.getItemLookups as jest.Mock).mockResolvedValue({
        items: [{ id: 'phys-group-whole', name: 'KitchenAid Stand Mixer', category: 'Kitchen' }],
        total: 1,
        page: 1,
        limit: 500,
        totalPages: 1,
      });

      const req = new NextRequest('http://localhost:3000/api/registry/items?limit=500&mode=lookup');
      const res = await getItems(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      const payload = body.data ?? body;

      expect(registryService.getItemLookups).toHaveBeenCalledWith({
        page: 1,
        limit: 500,
        category: undefined,
        minPrice: undefined,
        maxPrice: undefined,
        sortBy: undefined,
        excludeGroupGiftingRestricted: true,
      });
      expect(registryService.getAllItems).not.toHaveBeenCalled();
      expect(payload.items).toEqual([
        { id: 'phys-group-whole', name: 'KitchenAid Stand Mixer', category: 'Kitchen' },
      ]);
    });

    it('uses getItemLookups with excludeGroupGiftingRestricted=false for admin mode=lookup', async () => {
      (isAdminRequest as jest.Mock).mockResolvedValue(true);
      (registryService.getItemLookups as jest.Mock).mockResolvedValue({
        items: [
          { id: 'fund-cash-1', name: 'Honeymoon Fund', category: 'Funds' },
          { id: 'phys-group-whole', name: 'KitchenAid Stand Mixer', category: 'Kitchen' },
        ],
        total: 2,
        page: 1,
        limit: 500,
        totalPages: 1,
      });

      const req = new NextRequest('http://localhost:3000/api/registry/items?limit=500&mode=lookup');
      const res = await getItems(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      const payload = body.data ?? body;

      expect(registryService.getItemLookups).toHaveBeenCalledWith({
        page: 1,
        limit: 500,
        category: undefined,
        minPrice: undefined,
        maxPrice: undefined,
        sortBy: undefined,
        excludeGroupGiftingRestricted: false,
      });
      expect(registryService.getAllItems).not.toHaveBeenCalled();
      expect(payload.items).toHaveLength(2);
    });

    it('returns HTTP 400 when mode query parameter is unknown', async () => {
      const req = new NextRequest('http://localhost:3000/api/registry/items?mode=invalid');
      const res = await getItems(req);
      expect(res.status).toBe(400);
      expect(registryService.getAllItems).not.toHaveBeenCalled();
      expect(registryService.getItemLookups).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/registry/items/[id]', () => {
    it('returns 404 for cash funds and fractional group gifts for guests', async () => {
      (registryService.getItemById as jest.Mock).mockResolvedValueOnce(cashFundItem);
      const resFund = await getItemById(
        new NextRequest('http://localhost:3000/api/registry/items/fund-cash-1'),
        { params: Promise.resolve({ id: 'fund-cash-1' }) }
      );
      expect(resFund.status).toBe(404);

      (registryService.getItemById as jest.Mock).mockResolvedValueOnce(physicalGroupGiftPartial);
      const resPartial = await getItemById(
        new NextRequest('http://localhost:3000/api/registry/items/phys-group-partial'),
        { params: Promise.resolve({ id: 'phys-group-partial' }) }
      );
      expect(resPartial.status).toBe(404);
    });

    it('projects eligible physical group gift for guest callers', async () => {
      (registryService.getItemById as jest.Mock).mockResolvedValueOnce(physicalGroupGiftWhole);
      const res = await getItemById(
        new NextRequest('http://localhost:3000/api/registry/items/phys-group-whole'),
        { params: Promise.resolve({ id: 'phys-group-whole' }) }
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      const item = body.data ?? body;
      expect(item.id).toBe('phys-group-whole');
      expect(item.isGroupGift).toBe(false);
      expect(item.paymentHandle).toBeNull();
    });
  });

  describe('POST /api/registry/contribute', () => {
    it('accepts whole-unit full-price PHYSICAL claim even when stored isGroupGift is true', async () => {
      (registryService.getItemById as jest.Mock).mockResolvedValue(physicalGroupGiftWhole);
      (registryService.contributeToItem as jest.Mock).mockResolvedValue({
        ...physicalGroupGiftWhole,
        amountContributed: 300,
        purchased: true,
        contributors: [
          {
            id: 'c-1',
            name: 'Guest Buyer',
            email: 'guest@example.com',
            amount: 300,
            status: 'RESERVED',
            date: new Date().toISOString(),
          },
        ],
      });

      const req = new NextRequest('http://localhost:3000/api/registry/contribute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'phys-group-whole',
          name: 'Guest Buyer',
          email: 'guest@example.com',
          amount: 300,
          coverFee: false,
        }),
      });
      const res = await contributeToRegistry(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      const item = body.data ?? body;
      expect(item.isGroupGift).toBe(false);
      expect(item.paymentHandle).toBeNull();
    });

    it('rejects cash funds and fractional amounts with HTTP 400', async () => {
      (registryService.getItemById as jest.Mock).mockResolvedValueOnce(cashFundItem);
      const resFund = await contributeToRegistry(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemId: 'fund-cash-1',
            name: 'Guest Buyer',
            email: 'guest@example.com',
            amount: 1000,
            coverFee: false,
          }),
        })
      );
      expect(resFund.status).toBe(400);

      (registryService.getItemById as jest.Mock).mockResolvedValueOnce(physicalGroupGiftWhole);
      const resFractional = await contributeToRegistry(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemId: 'phys-group-whole',
            name: 'Guest Buyer',
            email: 'guest@example.com',
            amount: 100,
            coverFee: false,
          }),
        })
      );
      expect(resFractional.status).toBe(400);
    });
  });

  describe('POST /api/registry/payment-intent', () => {
    it('accepts whole-unit full-price PHYSICAL card intent with HTTP 200', async () => {
      (registryService.getItemById as jest.Mock).mockResolvedValue(physicalGroupGiftWhole);

      const req = new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: 'phys-group-whole',
          amount: 300,
          coverFee: false,
        }),
      });
      const res = await createPaymentIntent(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      const payload = body.data ?? body;
      expect(payload.paymentIntentId).toBe('pi_test_whole_unit');
    });

    it('rejects funds and fractional amounts with HTTP 400', async () => {
      (registryService.getItemById as jest.Mock).mockResolvedValueOnce(cashFundItem);
      const resFund = await createPaymentIntent(
        new NextRequest('http://localhost:3000/api/registry/payment-intent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemId: 'fund-cash-1',
            amount: 1000,
            coverFee: false,
          }),
        })
      );
      expect(resFund.status).toBe(400);

      (registryService.getItemById as jest.Mock).mockResolvedValueOnce(physicalGroupGiftWhole);
      const resFractional = await createPaymentIntent(
        new NextRequest('http://localhost:3000/api/registry/payment-intent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemId: 'phys-group-whole',
            amount: 150,
            coverFee: false,
          }),
        })
      );
      expect(resFractional.status).toBe(400);
    });
  });
});
