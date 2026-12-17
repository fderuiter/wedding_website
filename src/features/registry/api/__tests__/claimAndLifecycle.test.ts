/** @jest-environment node */

import { NextRequest } from 'next/server';
import { signCompactToken } from '@/core/auth/tokenCookieHelpers';
import { middleware } from '@/middleware';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import { getAppConfig } from '@/lib/config';
import { getActiveContextRequest } from '@/lib/requestContext';
import { MultiChannelMessagingProvider } from '@/features/broadcast';
import {
  signContributorActionToken,
  verifyContributorActionToken,
} from '../../lib/contributorToken';
import { GET as claimGET, POST as claimPOST } from '../claim';
import { POST as adminActionPOST } from '@/app/api/admin/contributors/[id]/action/route';
import { registryService } from '../../service';

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn().mockResolvedValue(false),
}));

jest.mock('@/core/auth/guest.server', () => ({
  isGuestRequest: jest.fn().mockResolvedValue(false),
}));

jest.mock('@/core/auth/guestInviteToken', () => ({
  getSignedGuestInviteSession: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  getGuestInviteSession: jest.fn().mockResolvedValue(null),
  GUEST_INVITE_COOKIE: 'guest_invite',
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({
    modules: ['registry', 'groupGifting'],
    emailProvider: 'smtp',
    smtpHost: 'smtp.wedding.test',
    contactEmail: 'couple@wedding.test',
    baseUrl: 'https://couple.wedding.test',
    defaultPaymentHandleType: 'Venmo',
    defaultPaymentHandle: '@couple-venmo',
  }),
}));

jest.mock('../../service', () => ({
  registryService: {
    getContributorWithItem: jest.fn(),
    getClaimHubContributions: jest.fn(),
    confirmContribution: jest.fn(),
    cancelReservedContribution: jest.fn(),
    voidContribution: jest.fn(),
    markContributorReminderSent: jest.fn(),
    claimContributorEmailSend: jest.fn().mockResolvedValue(true),
  },
}));

describe('Contributor Signed Links, Scanner-Safe Claims, Middleware & Admin Lifecycle API', () => {
  const originalSessionSecret = process.env.GUEST_SESSION_SECRET;
  const originalPasscode = process.env.GUEST_PASSCODE;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GUEST_SESSION_SECRET = 'test-guest-session-secret-at-least-32-chars!!';
    process.env.GUEST_PASSCODE = 'wedding2026';
    (isAdminRequest as jest.Mock).mockResolvedValue(false);
    (isGuestRequest as jest.Mock).mockResolvedValue(false);
  });

  afterAll(() => {
    process.env.GUEST_SESSION_SECRET = originalSessionSecret;
    process.env.GUEST_PASSCODE = originalPasscode;
  });

  describe('signContributorActionToken & verifyContributorActionToken', () => {
    it('verifies valid tokens and rejects forged, expired, wrong-scope, or GUEST_PASSCODE-signed tokens', async () => {
      const confirmToken = await signContributorActionToken({
        contributorId: 'contrib-123',
        action: 'confirm',
      });

      const verified = await verifyContributorActionToken(confirmToken, 'confirm');
      expect(verified).toMatchObject({
        contributorId: 'contrib-123',
        action: 'confirm',
      });

      // Wrong expected scope rejected
      expect(await verifyContributorActionToken(confirmToken, 'cancel')).toBeNull();

      // Forged token signed with attacker secret or GUEST_PASSCODE rejected
      const forgedWithPasscode = await signCompactToken(
        {
          contributorId: 'contrib-123',
          action: 'confirm',
          iat: Date.now(),
          exp: Date.now() + 60_000,
        },
        'wedding2026'
      );
      expect(await verifyContributorActionToken(forgedWithPasscode)).toBeNull();

      // Expired token rejected
      const expiredToken = await signContributorActionToken({
        contributorId: 'contrib-123',
        action: 'cancel',
        iat: Date.now() - 120_000,
        exp: Date.now() - 60_000,
      });
      expect(await verifyContributorActionToken(expiredToken)).toBeNull();

      // Misconfiguration where GUEST_SESSION_SECRET === GUEST_PASSCODE throws on signing and fails verification
      process.env.GUEST_SESSION_SECRET = 'wedding2026';
      await expect(
        signContributorActionToken({ contributorId: 'contrib-123', action: 'confirm' })
      ).rejects.toThrow('GUEST_SESSION_SECRET must not use the value of GUEST_PASSCODE');
      expect(await verifyContributorActionToken(confirmToken)).toBeNull();
    });
  });

  describe('Edge middleware public exclusions', () => {
    it('allows unauthenticated access to /guest/claim and /api/registry/claim while protecting /registry and /api/admin/*', async () => {
      const claimPageRes = await middleware(
        new NextRequest('http://localhost:3000/guest/claim?token=abc', {
          headers: { host: 'localhost:3000' },
        })
      );
      expect(claimPageRes.status).toBe(200);

      const claimApiRes = await middleware(
        new NextRequest('http://localhost:3000/api/registry/claim?token=abc', {
          headers: { host: 'localhost:3000' },
        })
      );
      expect(claimApiRes.status).toBe(200);

      const protectedRegistryRes = await middleware(
        new NextRequest('http://localhost:3000/registry', {
          headers: { host: 'localhost:3000' },
        })
      );
      expect(protectedRegistryRes.status).toBe(303);

      const protectedAdminActionRes = await middleware(
        new NextRequest('http://localhost:3000/api/admin/contributors/c-1/action', {
          method: 'POST',
          headers: { host: 'localhost:3000' },
        })
      );
      expect(protectedAdminActionRes.status).toBe(401);
    });
  });

  describe('GET & POST /api/registry/claim (scanner-safe flow)', () => {
    it('returns non-PII preview on GET without mutating DB, then confirms or cancels only on explicit POST', async () => {
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      try {
        const confirmToken = await signContributorActionToken({
          contributorId: 'c-reserved-99',
          action: 'confirm',
        });
        const cancelToken = await signContributorActionToken({
          contributorId: 'c-reserved-99',
          action: 'cancel',
        });

        (registryService.getContributorWithItem as jest.Mock).mockResolvedValue({
          contributor: {
            id: 'c-reserved-99',
            name: 'Private Guest Name',
            email: 'private@example.com',
            message: 'Secret gift note',
            trackingNumber: '1ZSECRET',
            amount: 120,
            refundedAmount: 0,
            status: 'RESERVED',
          },
          item: {
            id: 'item-fund-99',
            name: 'Honeymoon Flight Fund',
            itemType: 'CASH_FUND',
            isGroupGift: true,
            isSample: false,
            price: 500,
            amountContributed: 120,
            purchased: false,
            contributors: [],
          },
        });

        // 1. Token preview via POST { action: 'preview', token } -> zero mutations, zero PII, private no-store headers
        const previewRes = await claimPOST(
          new NextRequest('http://localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'preview', token: confirmToken }),
          })
        );
        expect(previewRes.status).toBe(200);
        expect(previewRes.headers.get('cache-control')).toBe('private, no-store');
        expect(previewRes.headers.get('vary')).toContain('Cookie');
        const previewJson = await previewRes.json();
        expect(previewJson.data).toEqual({
          action: 'confirm',
          status: 'RESERVED',
          amount: 120,
          unitCount: null,
          unitPrice: 500,
          requestedUnits: 1,
          itemId: 'item-fund-99',
          itemName: 'Honeymoon Flight Fund',
          itemType: 'CASH_FUND',
          isGroupGift: true,
          vendorUrl: null,
          paymentHandle: '@couple-venmo',
          paymentHandleType: 'Venmo',
        });
        expect(JSON.stringify(previewJson)).not.toContain('Private Guest Name');
        expect(JSON.stringify(previewJson)).not.toContain('private@example.com');
        expect(JSON.stringify(previewJson)).not.toContain('Secret gift note');
        expect(registryService.confirmContribution).not.toHaveBeenCalled();
        expect(registryService.cancelReservedContribution).not.toHaveBeenCalled();
        expect(sendEmailSpy).not.toHaveBeenCalled();

        // 1b. Query-string bearer tokens on GET /api/registry/claim must be rejected with 400 and never cached
        const rejectedGetTokenRes = await claimGET(
          new NextRequest(
            `http://localhost:3000/api/registry/claim?token=${encodeURIComponent(confirmToken)}`
          )
        );
        expect(rejectedGetTokenRes.status).toBe(400);
        expect(rejectedGetTokenRes.headers.get('cache-control')).toBe('private, no-store');
        expect(rejectedGetTokenRes.headers.get('vary')).toContain('Cookie');

        const rejectedGetHubTokensRes = await claimGET(
          new NextRequest(
            `http://localhost:3000/api/registry/claim?hub=1&token=${encodeURIComponent(confirmToken)}&tokens=${encodeURIComponent(cancelToken)}`
          )
        );
        expect(rejectedGetHubTokensRes.status).toBe(400);
        expect(rejectedGetHubTokensRes.headers.get('cache-control')).toBe('private, no-store');
        expect(rejectedGetHubTokensRes.headers.get('vary')).toContain('Cookie');

        // 1c. Unknown POST action must be rejected with 400 without mutating DB
        const unknownActionRes = await claimPOST(
          new NextRequest('http://localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'invalid', token: confirmToken }),
          })
        );
        expect(unknownActionRes.status).toBe(400);
        expect(unknownActionRes.headers.get('cache-control')).toBe('private, no-store');
        expect(unknownActionRes.headers.get('vary')).toContain('Cookie');
        expect(registryService.confirmContribution).not.toHaveBeenCalled();

        // 2. Explicit form POST confirms RESERVED -> CONFIRMED and dispatches delayed couple alert
        (registryService.confirmContribution as jest.Mock).mockResolvedValueOnce({
          changed: true,
          previousStatus: 'RESERVED',
          contributor: {
            id: 'c-reserved-99',
            name: 'Private Guest Name',
            email: 'private@example.com',
            message: 'Secret gift note',
            amount: 120,
            refundedAmount: 0,
            status: 'CONFIRMED',
          },
          item: {
            id: 'item-fund-99',
            name: 'Honeymoon Flight Fund',
            itemType: 'CASH_FUND',
            isGroupGift: true,
            price: 500,
            amountContributed: 120,
            purchased: false,
            contributors: [],
          },
        });

        const postConfirmRes = await claimPOST(
          new NextRequest('http://localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ token: confirmToken }),
          })
        );
        expect(postConfirmRes.status).toBe(200);
        expect(postConfirmRes.headers.get('cache-control')).toBe('private, no-store');
        expect(postConfirmRes.headers.get('vary')).toContain('Cookie');
        const confirmJson = await postConfirmRes.json();
        expect(confirmJson.data.status).toBe('CONFIRMED');
        expect(registryService.confirmContribution).toHaveBeenCalledWith('c-reserved-99', 'Guest');
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);
        expect(sendEmailSpy.mock.calls[0][0].to).toBe('couple@wedding.test');

        // 3. Explicit form POST with cancelToken cancels RESERVED -> CANCELLED and reopens item
        (registryService.cancelReservedContribution as jest.Mock).mockResolvedValueOnce({
          changed: true,
          previousStatus: 'RESERVED',
          contributor: {
            id: 'c-reserved-99',
            name: 'Private Guest Name',
            amount: 120,
            refundedAmount: 0,
            status: 'CANCELLED',
          },
          item: {
            id: 'item-fund-99',
            name: 'Honeymoon Flight Fund',
            price: 500,
            amountContributed: 0,
            purchased: false,
            contributors: [],
          },
        });

        const postCancelRes = await claimPOST(
          new NextRequest('http://localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ token: cancelToken }),
          })
        );
        expect(postCancelRes.status).toBe(200);
        expect(postCancelRes.headers.get('cache-control')).toBe('private, no-store');
        expect(postCancelRes.headers.get('vary')).toContain('Cookie');
        const cancelJson = await postCancelRes.json();
        expect(cancelJson.data.status).toBe('CANCELLED');
        expect(cancelJson.data.item.amountContributed).toBe(0);

        // 4. Physical item claim preview returns vendorUrl + shippingAddress with zero DB mutations, and POST forwards optional order tracking details
        (getAppConfig as jest.Mock).mockResolvedValueOnce({
          modules: { registry: true, groupGifting: true },
          contactEmail: 'couple@wedding.test',
          partner1Name: 'Alex',
          partner2Name: 'Taylor',
          shippingRecipientName: 'Alex & Taylor',
          shippingAddressLine1: '742 Evergreen Terrace',
          shippingCity: 'Portland',
          shippingState: 'OR',
          shippingZip: '97205',
          shippingCountry: 'United States',
        });
        const physicalConfirmToken = await signContributorActionToken({
          contributorId: 'c-phys-42',
          action: 'confirm',
        });
        (registryService.getContributorWithItem as jest.Mock).mockResolvedValue({
          contributor: {
            id: 'c-phys-42',
            name: 'Passcode Guest',
            email: 'guest@example.com',
            amount: 180,
            refundedAmount: 0,
            status: 'RESERVED',
          },
          item: {
            id: 'item-phys-42',
            name: 'Dutch Oven',
            itemType: 'PHYSICAL',
            isGroupGift: false,
            isSample: false,
            vendorUrl: 'https://retailer.example.com/dutch-oven',
            price: 180,
            amountContributed: 0,
            purchased: true,
            contributors: [],
          },
        });

        const physPreviewRes = await claimPOST(
          new NextRequest('http://localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'preview', token: physicalConfirmToken }),
          })
        );
        expect(physPreviewRes.status).toBe(200);
        expect(physPreviewRes.headers.get('cache-control')).toBe('private, no-store');
        expect(physPreviewRes.headers.get('vary')).toContain('Cookie');
        const physPreviewJson = await physPreviewRes.json();
        expect(physPreviewJson.data.vendorUrl).toBe('https://retailer.example.com/dutch-oven');
        expect(physPreviewJson.data.shippingAddress).toMatchObject({
          recipientName: 'Alex & Taylor',
          addressLine1: '742 Evergreen Terrace',
          city: 'Portland',
          state: 'OR',
          zip: '97205',
        });
        expect(registryService.confirmContribution).toHaveBeenCalledTimes(1);

        (registryService.confirmContribution as jest.Mock).mockResolvedValueOnce({
          changed: true,
          previousStatus: 'RESERVED',
          contributor: {
            id: 'c-phys-42',
            name: 'Passcode Guest',
            email: 'guest@example.com',
            amount: 180,
            refundedAmount: 0,
            status: 'CONFIRMED',
            retailerOrderNumber: 'ORD-7788',
            carrier: 'FedEx',
            trackingNumber: '777123456789',
          },
          item: {
            id: 'item-phys-42',
            name: 'Dutch Oven',
            itemType: 'PHYSICAL',
            isGroupGift: false,
            price: 180,
            amountContributed: 180,
            purchased: true,
            contributors: [],
          },
        });

        const physPostRes = await claimPOST(
          new NextRequest('http://localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              token: physicalConfirmToken,
              retailerOrderNumber: ' ORD-7788 ',
              carrier: ' FedEx ',
              trackingNumber: ' 777123456789 ',
            }),
          })
        );
        expect(physPostRes.status).toBe(200);
        expect(registryService.confirmContribution).toHaveBeenLastCalledWith(
          'c-phys-42',
          'Guest',
          {
            retailerOrderNumber: 'ORD-7788',
            carrier: 'FedEx',
            trackingNumber: '777123456789',
          }
        );
      } finally {
        sendEmailSpy.mockRestore();
      }
    });
  });

  describe('POST /api/admin/contributors/[id]/action', () => {
    it('rejects unauthenticated requests with 401 and executes confirm, remind, and void for admins', async () => {
      const unauthRes = await adminActionPOST(
        new NextRequest('http://localhost:3000/api/admin/contributors/c-1/action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'confirm' }),
        }),
        { params: Promise.resolve({ id: 'c-1' }) }
      );
      expect(unauthRes.status).toBe(401);

      (isAdminRequest as jest.Mock).mockResolvedValue(true);
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      try {
        // Polite Reminder action
        (registryService.getContributorWithItem as jest.Mock).mockResolvedValueOnce({
          contributor: {
            id: 'c-remind-1',
            name: 'Reminder Guest',
            email: 'remind@example.com',
            amount: 80,
            refundedAmount: 0,
            status: 'RESERVED',
          },
          item: {
            id: 'item-remind-1',
            name: 'Toaster',
            itemType: 'PHYSICAL',
            vendorUrl: 'https://vendor.example.com/toaster',
          },
        });
        (registryService.markContributorReminderSent as jest.Mock).mockResolvedValueOnce({
          id: 'c-remind-1',
          status: 'RESERVED',
          refundedAmount: 0,
          reminderEmailSentAt: '2026-11-22T12:00:00.000Z',
        });

        const remindRes = await adminActionPOST(
          new NextRequest('http://localhost:3000/api/admin/contributors/c-remind-1/action', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'remind' }),
          }),
          { params: Promise.resolve({ id: 'c-remind-1' }) }
        );
        expect(remindRes.status).toBe(200);
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);
        expect(sendEmailSpy.mock.calls[0][0].to).toBe('remind@example.com');
        expect(sendEmailSpy.mock.calls[0][0].body).toContain('/guest/claim?token=');
        expect(registryService.markContributorReminderSent).toHaveBeenCalledWith('c-remind-1');

        // Void action
        (registryService.voidContribution as jest.Mock).mockResolvedValueOnce({
          changed: true,
          previousStatus: 'RESERVED',
          contributor: {
            id: 'c-remind-1',
            status: 'CANCELLED',
            refundedAmount: 0,
            reminderEmailSentAt: null,
          },
          item: {
            id: 'item-remind-1',
            name: 'Toaster',
            price: 80,
            amountContributed: 0,
            purchased: false,
            contributors: [],
          },
        });

        const voidRes = await adminActionPOST(
          new NextRequest('http://localhost:3000/api/admin/contributors/c-remind-1/action', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'void' }),
          }),
          { params: Promise.resolve({ id: 'c-remind-1' }) }
        );
        expect(voidRes.status).toBe(200);
        const voidJson = await voidRes.json();
        expect(voidJson.data.contributor.status).toBe('CANCELLED');
        expect(voidJson.data.item.amountContributed).toBe(0);
      } finally {
        sendEmailSpy.mockRestore();
      }
    });

    it('defers confirm alert via after() in claim and admin confirm routes while keeping admin remind synchronous', async () => {
      const runWithAfterScope = (
        globalThis as unknown as {
          __runWithAfterScope: <T>(cb: () => Promise<T>) => Promise<{
            result: T;
            flush: () => Promise<void>;
            pendingCount: () => number;
          }>;
        }
      ).__runWithAfterScope;

      (isAdminRequest as jest.Mock).mockResolvedValue(true);
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockImplementation(async () => {
          await new Promise((resolve) => setTimeout(resolve, 60));
          return { success: true };
        });

      try {
        // 1. POST /api/registry/claim confirm defers couple alert via after()
        const confirmToken = await signContributorActionToken({
          contributorId: 'c-deferred-claim-1',
          action: 'confirm',
        });
        (registryService.getContributorWithItem as jest.Mock).mockResolvedValueOnce({
          contributor: {
            id: 'c-deferred-claim-1',
            name: 'Deferred Claim Guest',
            email: 'claim-guest@example.com',
            amount: 95,
            refundedAmount: 0,
            status: 'RESERVED',
          },
          item: {
            id: 'item-deferred-claim-1',
            name: 'Stand Mixer',
            itemType: 'PHYSICAL',
            isGroupGift: false,
            isSample: false,
            price: 95,
            amountContributed: 95,
            purchased: true,
            contributors: [],
          },
        });
        (registryService.confirmContribution as jest.Mock).mockResolvedValueOnce({
          changed: true,
          previousStatus: 'RESERVED',
          contributor: {
            id: 'c-deferred-claim-1',
            name: 'Deferred Claim Guest',
            email: 'claim-guest@example.com',
            amount: 95,
            refundedAmount: 0,
            status: 'CONFIRMED',
          },
          item: {
            id: 'item-deferred-claim-1',
            name: 'Stand Mixer',
            itemType: 'PHYSICAL',
            isGroupGift: false,
            price: 95,
            amountContributed: 95,
            purchased: true,
            contributors: [],
          },
        });

        const claimScope = await runWithAfterScope(() =>
          claimPOST(
            new NextRequest('http://localhost:3000/api/registry/claim', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ token: confirmToken }),
            })
          )
        );
        expect(claimScope.result.status).toBe(200);
        const claimJson = await claimScope.result.json();
        expect(claimJson.data.status).toBe('CONFIRMED');
        expect(claimScope.pendingCount()).toBe(1);
        expect(sendEmailSpy).not.toHaveBeenCalled();

        await claimScope.flush();
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);
        expect(sendEmailSpy.mock.calls[0][0].to).toBe('couple@wedding.test');

        // 2. POST /api/admin/contributors/[id]/action confirm defers couple alert via after()
        (registryService.confirmContribution as jest.Mock).mockResolvedValueOnce({
          changed: true,
          previousStatus: 'RESERVED',
          contributor: {
            id: 'c-deferred-admin-1',
            name: 'Admin Confirmed Guest',
            email: 'admin-confirm@example.com',
            amount: 150,
            refundedAmount: 0,
            status: 'CONFIRMED',
            reminderEmailSentAt: null,
          },
          item: {
            id: 'item-deferred-admin-1',
            name: 'Espresso Machine',
            itemType: 'PHYSICAL',
            isGroupGift: false,
            price: 150,
            amountContributed: 150,
            purchased: true,
            contributors: [],
          },
        });

        const adminConfirmScope = await runWithAfterScope(() =>
          adminActionPOST(
            new NextRequest('http://localhost:3000/api/admin/contributors/c-deferred-admin-1/action', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'confirm' }),
            }),
            { params: Promise.resolve({ id: 'c-deferred-admin-1' }) }
          )
        );
        expect(adminConfirmScope.result.status).toBe(200);
        const adminConfirmJson = await adminConfirmScope.result.json();
        expect(adminConfirmJson.data.contributor.status).toBe('CONFIRMED');
        expect(adminConfirmScope.pendingCount()).toBe(1);
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);

        await adminConfirmScope.flush();
        expect(sendEmailSpy).toHaveBeenCalledTimes(2);
        expect(sendEmailSpy.mock.calls[1][0].to).toBe('couple@wedding.test');

        // 3. Outside request scope, admin confirm falls back to inline execution
        (registryService.confirmContribution as jest.Mock).mockResolvedValueOnce({
          changed: true,
          previousStatus: 'RESERVED',
          contributor: {
            id: 'c-inline-admin-1',
            name: 'Inline Admin Guest',
            email: 'inline-admin@example.com',
            amount: 60,
            refundedAmount: 0,
            status: 'CONFIRMED',
            reminderEmailSentAt: null,
          },
          item: {
            id: 'item-inline-admin-1',
            name: 'Kettle',
            itemType: 'PHYSICAL',
            isGroupGift: false,
            price: 60,
            amountContributed: 60,
            purchased: true,
            contributors: [],
          },
        });
        const inlineAdminConfirmRes = await adminActionPOST(
          new NextRequest('http://localhost:3000/api/admin/contributors/c-inline-admin-1/action', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'confirm' }),
          }),
          { params: Promise.resolve({ id: 'c-inline-admin-1' }) }
        );
        expect(inlineAdminConfirmRes.status).toBe(200);
        expect(sendEmailSpy).toHaveBeenCalledTimes(3);

        // 4. POST /api/admin/contributors/[id]/action remind remains synchronous inside after() scope
        (registryService.getContributorWithItem as jest.Mock).mockResolvedValueOnce({
          contributor: {
            id: 'c-sync-remind-1',
            name: 'Sync Remind Guest',
            email: 'sync-remind@example.com',
            amount: 80,
            refundedAmount: 0,
            status: 'RESERVED',
          },
          item: {
            id: 'item-sync-remind-1',
            name: 'Toaster',
            itemType: 'PHYSICAL',
          },
        });
        (registryService.markContributorReminderSent as jest.Mock).mockResolvedValueOnce({
          id: 'c-sync-remind-1',
          status: 'RESERVED',
          refundedAmount: 0,
          reminderEmailSentAt: '2026-11-22T12:00:00.000Z',
        });

        const remindScope = await runWithAfterScope(() =>
          adminActionPOST(
            new NextRequest('http://localhost:3000/api/admin/contributors/c-sync-remind-1/action', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'remind' }),
            }),
            { params: Promise.resolve({ id: 'c-sync-remind-1' }) }
          )
        );
        expect(remindScope.result.status).toBe(200);
        expect(remindScope.pendingCount()).toBe(0);
        expect(sendEmailSpy).toHaveBeenCalledTimes(4);
        expect(registryService.markContributorReminderSent).toHaveBeenCalledWith('c-sync-remind-1');

        // 5. Remind returns HTTP 400 when email delivery fails without marking reminder sent
        sendEmailSpy.mockResolvedValueOnce({ success: false, error: 'SMTP rejected recipient' });
        (registryService.getContributorWithItem as jest.Mock).mockResolvedValueOnce({
          contributor: {
            id: 'c-sync-remind-fail',
            name: 'Failing Remind Guest',
            email: 'fail-remind@example.com',
            amount: 80,
            refundedAmount: 0,
            status: 'RESERVED',
          },
          item: {
            id: 'item-sync-remind-1',
            name: 'Toaster',
            itemType: 'PHYSICAL',
          },
        });

        const failedRemindScope = await runWithAfterScope(() =>
          adminActionPOST(
            new NextRequest('http://localhost:3000/api/admin/contributors/c-sync-remind-fail/action', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'remind' }),
            }),
            { params: Promise.resolve({ id: 'c-sync-remind-fail' }) }
          )
        );
        expect(failedRemindScope.result.status).toBe(400);
        expect(failedRemindScope.pendingCount()).toBe(0);
        expect(registryService.markContributorReminderSent).not.toHaveBeenCalledWith(
          'c-sync-remind-fail'
        );
      } finally {
        sendEmailSpy.mockRestore();
      }
    });
  });

  describe('Multi-tenant contributor action token isolation', () => {
    const tenantAConfig = {
      id: 'site-tenant-a',
      subdomain: 'tenant-a',
      partner1Name: 'Alice',
      partner2Name: 'Aaron',
      modules: ['registry', 'groupGifting'],
      emailProvider: 'smtp',
      smtpHost: 'smtp.tenant-a.test',
      contactEmail: 'couple@tenant-a.test',
      baseUrl: 'https://tenant-a.localhost:3000',
      defaultPaymentHandleType: 'Venmo',
      defaultPaymentHandle: '@tenant-a-venmo',
      shippingRecipientName: 'Alice & Aaron',
      shippingAddressLine1: '100 Tenant A Lane',
      shippingCity: 'Austin',
      shippingState: 'TX',
      shippingZip: '78701',
      shippingCountry: 'USA',
      shippingDeliveryNotes: 'Leave on Tenant A porch',
    };

    const tenantBConfig = {
      id: 'site-tenant-b',
      subdomain: 'tenant-b',
      partner1Name: 'Bob',
      partner2Name: 'Blair',
      modules: ['registry', 'groupGifting'],
      emailProvider: 'smtp',
      smtpHost: 'smtp.tenant-b.test',
      contactEmail: 'couple@tenant-b.test',
      baseUrl: 'https://tenant-b.localhost:3000',
      defaultPaymentHandleType: 'Zelle',
      defaultPaymentHandle: 'bob@tenant-b.test',
      shippingRecipientName: 'Bob & Blair',
      shippingAddressLine1: '200 Secret Tenant B Blvd',
      shippingCity: 'Boston',
      shippingState: 'MA',
      shippingZip: '02101',
      shippingCountry: 'USA',
      shippingDeliveryNotes: 'Secret B gate code 9999',
    };

    const defaultMockConfig = {
      id: 'global',
      subdomain: null,
      modules: ['registry', 'groupGifting'],
      emailProvider: 'smtp',
      smtpHost: 'smtp.wedding.test',
      contactEmail: 'couple@wedding.test',
      baseUrl: 'https://couple.wedding.test',
      defaultPaymentHandleType: 'Venmo',
      defaultPaymentHandle: '@couple-venmo',
    };

    it('binds tenant claims and rejects cross-tenant or claimless tokens when MULTISITE_ENABLED=true while preserving single-site mode', async () => {
      const originalMultisite = process.env.MULTISITE_ENABLED;
      const originalAllowedHosts = process.env.ALLOWED_HOSTS;
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      try {
        process.env.MULTISITE_ENABLED = 'true';
        process.env.ALLOWED_HOSTS = 'localhost,127.0.0.1,*.localhost';

        (getAppConfig as jest.Mock).mockImplementation(async (siteIdOrSubdomain?: string) => {
          if (siteIdOrSubdomain === 'tenant-a' || siteIdOrSubdomain === 'site-tenant-a') {
            return tenantAConfig;
          }
          if (siteIdOrSubdomain === 'tenant-b' || siteIdOrSubdomain === 'site-tenant-b') {
            return tenantBConfig;
          }
          const activeReq = getActiveContextRequest();
          const host = activeReq?.headers?.get('host') || activeReq?.nextUrl?.host || '';
          if (host.startsWith('tenant-a.')) return tenantAConfig;
          if (host.startsWith('tenant-b.')) return tenantBConfig;
          return defaultMockConfig;
        });

        const tenantAReq = new NextRequest('http://tenant-a.localhost:3000/api/registry/claim', {
          headers: { host: 'tenant-a.localhost:3000' },
        });
        const tenantBReq = new NextRequest('http://tenant-b.localhost:3000/api/registry/claim', {
          headers: { host: 'tenant-b.localhost:3000' },
        });

        // 1. Direct token signing and verification
        const tenantAToken = await signContributorActionToken({
          contributorId: 'c-tenant-a-1',
          action: 'confirm',
          req: tenantAReq,
          explicitConfig: tenantAConfig,
        });

        const verifiedOnA = await verifyContributorActionToken(
          tenantAToken,
          'confirm',
          tenantAReq
        );
        expect(verifiedOnA).toMatchObject({
          contributorId: 'c-tenant-a-1',
          action: 'confirm',
          siteId: 'site-tenant-a',
          subdomain: 'tenant-a',
        });

        // Cross-tenant verification rejected
        expect(await verifyContributorActionToken(tenantAToken, 'confirm', tenantBReq)).toBeNull();

        // Legacy claimless token rejected under MULTISITE_ENABLED=true
        const claimlessToken = await signCompactToken(
          {
            contributorId: 'c-tenant-a-1',
            action: 'confirm',
            iat: Date.now(),
            exp: Date.now() + 60_000,
          },
          process.env.GUEST_SESSION_SECRET!
        );
        expect(
          await verifyContributorActionToken(claimlessToken, 'confirm', tenantAReq)
        ).toBeNull();

        // 2. API endpoint isolation across GET single-token, GET hub mode, and POST mutation mode
        const sampleRecord = {
          contributor: {
            id: 'c-tenant-a-1',
            name: 'Tenant A Guest',
            email: 'guest-a@example.test',
            amount: 50,
            unitCount: 1,
            refundedAmount: 0,
            status: 'RESERVED',
          },
          item: {
            id: 'item-tenant-a-1',
            name: 'Espresso Machine',
            itemType: 'PHYSICAL',
            isGroupGift: false,
            isSample: false,
            price: 50,
            quantity: 1,
            amountContributed: 50,
            purchased: false,
            contributors: [],
          },
        };
        (registryService.getContributorWithItem as jest.Mock).mockResolvedValue(sampleRecord);
        (registryService.getClaimHubContributions as jest.Mock).mockResolvedValue([sampleRecord]);
        (registryService.confirmContribution as jest.Mock).mockResolvedValue({
          changed: true,
          previousStatus: 'RESERVED',
          contributor: { ...sampleRecord.contributor, status: 'CONFIRMED' },
          item: sampleRecord.item,
        });

        // Single-token POST preview: tenant-a returns 200, tenant-b returns 401 with zero tenant-b data
        const getARes = await claimPOST(
          new NextRequest('http://tenant-a.localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: {
              host: 'tenant-a.localhost:3000',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ action: 'preview', token: tenantAToken }),
          })
        );
        expect(getARes.status).toBe(200);
        const getAJson = await getARes.json();
        expect(getAJson.data.shippingAddress?.addressLine1).toBe('100 Tenant A Lane');
        expect(getAJson.data.paymentHandle).toBe('@tenant-a-venmo');

        const getBRes = await claimPOST(
          new NextRequest('http://tenant-b.localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: {
              host: 'tenant-b.localhost:3000',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ action: 'preview', token: tenantAToken }),
          })
        );
        expect(getBRes.status).toBe(401);
        const getBText = JSON.stringify(await getBRes.json());
        expect(getBText).not.toContain('200 Secret Tenant B Blvd');
        expect(getBText).not.toContain('bob@tenant-b.test');
        expect(getBText).not.toContain('Secret B gate code 9999');

        // Hub POST preview: tenant-a returns 200, tenant-b returns 401
        const hubARes = await claimPOST(
          new NextRequest('http://tenant-a.localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: {
              host: 'tenant-a.localhost:3000',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ action: 'preview', hub: true, token: tenantAToken }),
          })
        );
        expect(hubARes.status).toBe(200);
        const hubAJson = await hubARes.json();
        expect(hubAJson.data.coupleNames).toBe('Alice & Aaron');
        expect(hubAJson.data.shippingAddress?.addressLine1).toBe('100 Tenant A Lane');

        const hubBRes = await claimPOST(
          new NextRequest('http://tenant-b.localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: {
              host: 'tenant-b.localhost:3000',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ action: 'preview', hub: true, token: tenantAToken }),
          })
        );
        expect(hubBRes.status).toBe(401);
        const hubBText = JSON.stringify(await hubBRes.json());
        expect(hubBText).not.toContain('Bob & Blair');
        expect(hubBText).not.toContain('200 Secret Tenant B Blvd');

        // POST mutation: tenant-b returns 401 without mutating, tenant-a returns 200
        const postBRes = await claimPOST(
          new NextRequest('http://tenant-b.localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: {
              host: 'tenant-b.localhost:3000',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ token: tenantAToken }),
          })
        );
        expect(postBRes.status).toBe(401);
        expect(registryService.confirmContribution).not.toHaveBeenCalled();

        const postARes = await claimPOST(
          new NextRequest('http://tenant-a.localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: {
              host: 'tenant-a.localhost:3000',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ token: tenantAToken }),
          })
        );
        expect(postARes.status).toBe(200);
        expect(registryService.confirmContribution).toHaveBeenCalledTimes(1);

        // 3. Single-site mode (MULTISITE_ENABLED=false) remains unchanged
        process.env.MULTISITE_ENABLED = 'false';
        expect(
          await verifyContributorActionToken(claimlessToken, 'confirm', tenantBReq)
        ).toMatchObject({
          contributorId: 'c-tenant-a-1',
          action: 'confirm',
        });
        const singleSiteRes = await claimPOST(
          new NextRequest('http://localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: {
              host: 'localhost:3000',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ action: 'preview', token: claimlessToken }),
          })
        );
        expect(singleSiteRes.status).toBe(200);
      } finally {
        sendEmailSpy.mockRestore();
        (getAppConfig as jest.Mock).mockResolvedValue(defaultMockConfig);
        if (originalMultisite === undefined) {
          delete process.env.MULTISITE_ENABLED;
        } else {
          process.env.MULTISITE_ENABLED = originalMultisite;
        }
        if (originalAllowedHosts === undefined) {
          delete process.env.ALLOWED_HOSTS;
        } else {
          process.env.ALLOWED_HOSTS = originalAllowedHosts;
        }
      }
    });
  });
});
