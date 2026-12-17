/** @jest-environment node */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { AppConfigSchema, PublicAppConfigSchema } from '@/features/content';
import { MultiChannelMessagingProvider } from '@/features/broadcast';
import {
  runWithRequestContext,
  setHydratedGuestInvitation,
} from '@/lib/requestContext';
import {
  toAdminAppConfig,
  toPublicAppConfig,
} from '@/lib/config';
import { isAdminRequest } from '@/core/auth/auth.server';
import { signGuestToken } from '@/core/auth/guest.server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { GET as exportBackup } from '@/app/api/admin/maintenance/export/route';
import { POST as importBackup } from '@/app/api/admin/maintenance/import/route';
import { GET as capabilitiesGET } from '../api/capabilities';
import { POST as contributePOST } from '../api/contribute';
import { POST as paymentIntentPOST } from '../api/payment-intent';
import { GET as claimGET, POST as claimPOST } from '../api/claim';
import { getStripeInstance } from '@/lib/stripe';
import { registryService } from '../service';
import {
  signContributorActionToken,
  verifyContributorActionToken,
} from '../lib/contributorToken';

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn().mockResolvedValue(false),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  getGuestInviteSession: jest.fn().mockResolvedValue(null),
  GUEST_INVITE_COOKIE: 'guest_invite_session',
}));

const mockStripePaymentIntentsCreate = jest.fn();

jest.mock('@/lib/stripe', () => {
  const actual = jest.requireActual('@/lib/stripe');
  return {
    ...actual,
    getStripeInstance: jest.fn(() => ({
      paymentIntents: {
        create: mockStripePaymentIntentsCreate,
      },
    })),
  };
});

async function wipeAllTables() {
  await prisma.$transaction([
    prisma.broadcastRecipient.deleteMany(),
    prisma.broadcastMessage.deleteMany(),
    prisma.subEventRsvp.deleteMany(),
    prisma.subEventAccess.deleteMany(),
    prisma.subEvent.deleteMany(),
    prisma.contributor.deleteMany(),
    prisma.registryItem.deleteMany(),
    prisma.invitationCode.deleteMany(),
    prisma.seatingTable.deleteMany(),
    prisma.attraction.deleteMany(),
    prisma.weddingPartyMember.deleteMany(),
    prisma.media.deleteMany(),
    prisma.contentNode.deleteMany(),
    prisma.appConfig.deleteMany(),
    prisma.snapshotVersion.deleteMany(),
  ]);
}

async function readStreamResponseJson(res: Response) {
  const maybeMock = res as unknown as {
    bodyContent?: ReadableStream<Uint8Array>;
  };
  const stream = maybeMock.bodyContent ?? res.body;
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let out = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
    return JSON.parse(out);
  }
  return JSON.parse(await res.text());
}

function trackPrismaQueries() {
  const calls: string[] = [];
  const spies: Array<{ mockRestore: () => void }> = [];
  const delegates: Array<[string, Record<string, unknown>]> = [
    ['appConfig', prisma.appConfig as unknown as Record<string, unknown>],
    ['invitationCode', prisma.invitationCode as unknown as Record<string, unknown>],
    ['contributor', prisma.contributor as unknown as Record<string, unknown>],
    ['registryItem', prisma.registryItem as unknown as Record<string, unknown>],
    ['media', prisma.media as unknown as Record<string, unknown>],
  ];
  const operations = [
    'findUnique',
    'findUniqueOrThrow',
    'findFirst',
    'findFirstOrThrow',
    'findMany',
    'count',
    'aggregate',
    'groupBy',
  ];

  for (const [delegateName, delegate] of delegates) {
    for (const op of operations) {
      if (typeof delegate?.[op] === 'function') {
        const fnMap = delegate as Record<string, (...args: unknown[]) => unknown>;
        const original = fnMap[op].bind(delegate);
        const spy = jest.spyOn(fnMap, op).mockImplementation((...args: unknown[]) => {
          calls.push(`${delegateName}.${op}`);
          return original(...args);
        });
        spies.push(spy);
      }
    }
  }

  for (const rawOp of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) {
    const prismaRecord = prisma as unknown as Record<string, (...args: unknown[]) => unknown>;
    if (typeof prismaRecord[rawOp] === 'function') {
      const original = prismaRecord[rawOp].bind(prisma);
      const spy = jest.spyOn(prismaRecord, rawOp).mockImplementation((...args: unknown[]) => {
        calls.push(`prisma.${rawOp}`);
        return original(...args);
      });
      spies.push(spy);
    }
  }

  return {
    calls,
    restore() {
      for (const spy of spies) {
        spy.mockRestore();
      }
    },
  };
}

describe('Configurable Registry Access Tiers, Hold Quotas & Multi-Item Claim Hub (PostgreSQL Integration)', () => {
  const originalEnv = process.env;

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      GUEST_PASSCODE: 'wedding2027',
      GUEST_SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    };
    (isAdminRequest as jest.Mock).mockResolvedValue(false);
    (getGuestInviteSession as jest.Mock).mockResolvedValue(null);
    await wipeAllTables();
  });

  afterAll(async () => {
    process.env = originalEnv;
    await wipeAllTables();
    await prisma.$disconnect();
  });

  it('round-trips registryGiftAccessTier, shippingDisclosureTier, and maxPendingReservations in v2.0 backups while never leaking shipping PII in toPublicAppConfig', async () => {
    const created = await prisma.appConfig.create({
      data: {
        id: 'global',
        partner1Name: 'Alex',
        partner2Name: 'Taylor',
        brideName: 'Alex',
        groomName: 'Taylor',
        shippingRecipientName: 'Alex & Taylor Residence',
        shippingAddressLine1: '742 Evergreen Terrace',
        shippingAddressLine2: 'Suite 4B',
        shippingCity: 'Portland',
        shippingState: 'OR',
        shippingZip: '97205',
        shippingCountry: 'United States',
        shippingPhone: '(503) 555-0199',
        shippingDeliveryNotes: 'Leave inside covered porch',
        defaultPaymentHandleType: 'Venmo',
        defaultPaymentHandle: '@alex-and-taylor',
        registryGiftAccessTier: 'INVITED_HOUSEHOLDS',
        shippingDisclosureTier: 'POST_CLAIM_ONLY',
        maxPendingReservations: 3,
      },
    });

    const parsed = AppConfigSchema.parse(created);
    const publicDto = PublicAppConfigSchema.parse(toPublicAppConfig(parsed));
    const serializedPublic = JSON.stringify(publicDto);

    expect(serializedPublic).not.toContain('742 Evergreen Terrace');
    expect(serializedPublic).not.toContain('(503) 555-0199');
    expect(serializedPublic).not.toContain('Leave inside covered porch');
    expect('shippingAddressLine1' in publicDto).toBe(false);

    const adminDto = toAdminAppConfig(parsed);
    expect(adminDto.registryGiftAccessTier).toBe('INVITED_HOUSEHOLDS');
    expect(adminDto.shippingDisclosureTier).toBe('POST_CLAIM_ONLY');
    expect(adminDto.maxPendingReservations).toBe(3);

    // Export v2.0 JSON backup, wipe database, and re-import
    (isAdminRequest as jest.Mock).mockResolvedValue(true);
    const exportRes = await exportBackup(
      new NextRequest('http://localhost:3000/api/admin/maintenance/export')
    );
    expect(exportRes.status).toBe(200);
    const backupPayload = await readStreamResponseJson(exportRes);
    expect(backupPayload.version).toBe('2.0');
    expect(backupPayload.appConfig[0]).toMatchObject({
      registryGiftAccessTier: 'INVITED_HOUSEHOLDS',
      shippingDisclosureTier: 'POST_CLAIM_ONLY',
      maxPendingReservations: 3,
    });

    await wipeAllTables();

    const importRes = await importBackup(
      new NextRequest('http://localhost:3000/api/admin/maintenance/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(backupPayload),
      })
    );
    expect(importRes.status).toBe(200);

    const restored = await prisma.appConfig.findUniqueOrThrow({
      where: { id: 'global' },
    });
    expect(restored.registryGiftAccessTier).toBe('INVITED_HOUSEHOLDS');
    expect(restored.shippingDisclosureTier).toBe('POST_CLAIM_ONLY');
    expect(restored.maxPendingReservations).toBe(3);
    expect(restored.shippingAddressLine1).toBe('742 Evergreen Terrace');
  });

  it('includes group-gifted and reserved physical items in active catalog capabilities and enforces shippingDisclosureTier across PASSCODE_GUESTS, INVITED_HOUSEHOLDS, and POST_CLAIM_ONLY', async () => {
    await prisma.appConfig.create({
      data: {
        id: 'global',
        partner1Name: 'Alex',
        partner2Name: 'Taylor',
        shippingRecipientName: 'Alex & Taylor',
        shippingAddressLine1: '101 Maple Ave',
        shippingCity: 'Seattle',
        shippingState: 'WA',
        shippingZip: '98101',
        shippingCountry: 'United States',
        defaultPaymentHandleType: 'Venmo',
        defaultPaymentHandle: '@alex-taylor',
        registryGiftAccessTier: 'PASSCODE_GUESTS',
        shippingDisclosureTier: 'PASSCODE_GUESTS',
        maxPendingReservations: 4,
      },
    });

    const media = await prisma.media.create({
      data: { id: 'media-phys-1', url: '/images/espresso.jpg' },
    });

    // 1a. Group-gifted physical item counts toward hasActivePhysicalItems
    const groupPhysical = await prisma.registryItem.create({
      data: {
        id: 'item-group-phys',
        name: 'Espresso Machine',
        description: 'Dual boiler espresso maker',
        price: 600,
        category: 'Kitchen',
        imageId: media.id,
        itemType: 'PHYSICAL',
        isGroupGift: true,
        purchased: false,
        vendorUrl: 'https://retailer.example.com/espresso',
      },
    });

    let summary = await registryService.getActiveCatalogCapabilitiesSummary();
    expect(summary.hasActivePhysicalItems).toBe(true);

    // 1b. Single-unit physical item with purchased=true because of an active RESERVED hold STILL counts toward hasActivePhysicalItems
    await prisma.registryItem.delete({ where: { id: groupPhysical.id } });
    const reservedSingleUnit = await prisma.registryItem.create({
      data: {
        id: 'item-reserved-phys',
        name: 'Cast Iron Skillet',
        description: '12-inch seasoned skillet',
        price: 95,
        category: 'Kitchen',
        imageId: media.id,
        itemType: 'PHYSICAL',
        isGroupGift: false,
        quantity: 1,
        purchased: true,
        vendorUrl: 'https://retailer.example.com/skillet',
      },
    });
    await prisma.contributor.create({
      data: {
        id: 'contrib-active-hold',
        registryItem: { connect: { id: reservedSingleUnit.id } },
        name: 'Cousin Sam',
        amount: 95,
        status: 'RESERVED',
      },
    });

    summary = await registryService.getActiveCatalogCapabilitiesSummary();
    expect(summary.hasActivePhysicalItems).toBe(true);

    const guestToken = await signGuestToken({ guest: true });

    // 2a. Unauthenticated request never receives shippingAddress
    const unauthRes = await capabilitiesGET(
      new NextRequest('http://localhost:3000/api/registry/capabilities')
    );
    const unauthJson = await unauthRes.json();
    expect(unauthJson.data).toMatchObject({
      giftAccessTier: 'PASSCODE_GUESTS',
      shippingDisclosureTier: 'PASSCODE_GUESTS',
      maxPendingReservations: 4,
      hasShippingAddress: true,
    });
    expect(unauthJson.data.shippingAddress).toBeUndefined();

    // 2b. PASSCODE_GUESTS: passcode-authenticated guest receives shippingAddress
    const passcodeRes = await capabilitiesGET(
      new NextRequest('http://localhost:3000/api/registry/capabilities', {
        headers: { cookie: `guest_auth=${guestToken}` },
      })
    );
    const passcodeJson = await passcodeRes.json();
    expect(passcodeJson.data.shippingAddress?.addressLine1).toBe('101 Maple Ave');

    // 2c. INVITED_HOUSEHOLDS: passcode-only guest has shippingAddress withheld; verified household receives it
    await prisma.appConfig.update({
      where: { id: 'global' },
      data: { shippingDisclosureTier: 'INVITED_HOUSEHOLDS' },
    });

    const passcodeUnderInvitedRes = await capabilitiesGET(
      new NextRequest('http://localhost:3000/api/registry/capabilities', {
        headers: { cookie: `guest_auth=${guestToken}` },
      })
    );
    const passcodeUnderInvitedJson = await passcodeUnderInvitedRes.json();
    expect(passcodeUnderInvitedJson.data.shippingDisclosureTier).toBe('INVITED_HOUSEHOLDS');
    expect(passcodeUnderInvitedJson.data.hasShippingAddress).toBe(true);
    expect(passcodeUnderInvitedJson.data.shippingAddress).toBeUndefined();

    (getGuestInviteSession as jest.Mock).mockResolvedValueOnce({
      code: 'HOUSE27',
      guestName: 'The Rivera Family',
    });
    const invitedHouseholdRes = await capabilitiesGET(
      new NextRequest('http://localhost:3000/api/registry/capabilities', {
        headers: { cookie: `guest_auth=${guestToken}` },
      })
    );
    const invitedHouseholdJson = await invitedHouseholdRes.json();
    expect(invitedHouseholdJson.data.shippingAddress?.addressLine1).toBe('101 Maple Ave');

    // 2d. POST_CLAIM_ONLY: shippingAddress withheld pre-claim even for verified households, while hasShippingAddress=true
    await prisma.appConfig.update({
      where: { id: 'global' },
      data: { shippingDisclosureTier: 'POST_CLAIM_ONLY' },
    });

    (getGuestInviteSession as jest.Mock).mockResolvedValueOnce({
      code: 'HOUSE27',
      guestName: 'The Rivera Family',
    });
    const postClaimCapRes = await capabilitiesGET(
      new NextRequest('http://localhost:3000/api/registry/capabilities', {
        headers: { cookie: `guest_auth=${guestToken}` },
      })
    );
    const postClaimCapJson = await postClaimCapRes.json();
    expect(postClaimCapJson.data.shippingDisclosureTier).toBe('POST_CLAIM_ONLY');
    expect(postClaimCapJson.data.hasShippingAddress).toBe(true);
    expect(postClaimCapJson.data.shippingAddress).toBeUndefined();
  });

  it('enforces registryGiftAccessTier on POST /api/registry/contribute and reveals post-claim shippingAddress on physical claims under POST_CLAIM_ONLY', async () => {
    const sendEmailSpy = jest
      .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
      .mockResolvedValue({ success: true });

    try {
      await prisma.appConfig.create({
        data: {
          id: 'global',
          partner1Name: 'Alex',
          partner2Name: 'Taylor',
          shippingRecipientName: 'Alex & Taylor',
          shippingAddressLine1: '550 Blossom Way',
          shippingCity: 'Bend',
          shippingState: 'OR',
          shippingZip: '97701',
          shippingCountry: 'United States',
          defaultPaymentHandleType: 'Venmo',
          defaultPaymentHandle: '@alex-taylor',
          registryGiftAccessTier: 'PASSCODE_GUESTS',
          shippingDisclosureTier: 'POST_CLAIM_ONLY',
          maxPendingReservations: 5,
        },
      });

      const media = await prisma.media.create({
        data: { id: 'media-tier-test', url: '/images/kettle.jpg' },
      });
      const physicalItem = await prisma.registryItem.create({
        data: {
          id: 'item-tier-phys',
          name: 'Copper Kettle',
          description: 'Stovetop gooseneck kettle',
          price: 110,
          quantity: 3,
          category: 'Kitchen',
          imageId: media.id,
          itemType: 'PHYSICAL',
          isGroupGift: false,
          vendorUrl: 'https://retailer.example.com/kettle',
        },
      });
      const cashFund = await prisma.registryItem.create({
        data: {
          id: 'item-tier-fund',
          name: 'Kyoto Bullet Train Fund',
          description: 'Shinkansen tickets',
          price: 400,
          category: 'Honeymoon',
          imageId: media.id,
          itemType: 'CASH_FUND',
          isGroupGift: true,
        },
      });

      const guestToken = await signGuestToken({ guest: true });

      // 1. Default PASSCODE_GUESTS: passcode guest claims physical gift AND records zero-fee fund transfer without InvitationCode
      const claimPhysRes = await contributePOST(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `guest_auth=${guestToken}`,
          },
          body: JSON.stringify({
            itemId: physicalItem.id,
            name: 'Passcode Coworker',
            email: 'coworker@example.com',
            amount: 110,
          }),
        })
      );
      expect(claimPhysRes.status).toBe(200);
      const claimPhysBody = await claimPhysRes.json();
      expect(claimPhysBody.data.claimActions).toBeDefined();
      expect(claimPhysBody.data.claimActions.shippingAddress).toMatchObject({
        recipientName: 'Alex & Taylor',
        addressLine1: '550 Blossom Way',
        city: 'Bend',
        state: 'OR',
        zip: '97701',
      });

      const fundContribRes = await contributePOST(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `guest_auth=${guestToken}`,
          },
          body: JSON.stringify({
            itemId: cashFund.id,
            name: 'Passcode Coworker',
            email: 'coworker@example.com',
            amount: 75,
          }),
        })
      );
      expect(fundContribRes.status).toBe(200);

      // 2. Switch to INVITED_HOUSEHOLDS: passcode-only guest rejected with 403 + clear invitation code guidance
      await prisma.appConfig.update({
        where: { id: 'global' },
        data: { registryGiftAccessTier: 'INVITED_HOUSEHOLDS' },
      });

      const blockedPasscodeRes = await contributePOST(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `guest_auth=${guestToken}`,
          },
          body: JSON.stringify({
            itemId: physicalItem.id,
            name: 'Passcode Coworker',
            email: 'coworker@example.com',
            amount: 110,
          }),
        })
      );
      expect(blockedPasscodeRes.status).toBe(403);
      const blockedBody = await blockedPasscodeRes.json();
      expect(blockedBody.error.message ?? blockedBody.error).toMatch(/household invitation code/i);

      // 3. Verified household invitation code succeeds under INVITED_HOUSEHOLDS
      const inviteRow = await prisma.invitationCode.create({
        data: {
          id: 'inv-household-1',
          code: 'RIVERA27',
          guestName: 'Elena Rivera',
        },
      });
      (getGuestInviteSession as jest.Mock).mockResolvedValueOnce({
        code: inviteRow.code,
        guestName: inviteRow.guestName,
      });

      const allowedHouseholdRes = await contributePOST(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `guest_auth=${guestToken}`,
          },
          body: JSON.stringify({
            itemId: physicalItem.id,
            name: 'Elena Rivera',
            amount: 110,
          }),
        })
      );
      expect(allowedHouseholdRes.status).toBe(200);
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  it('enforces registryGiftAccessTier on POST /api/registry/payment-intent under INVITED_HOUSEHOLDS before Stripe resolution for Tier 2 passcode guests while allowing Tier 3 verified households and admins', async () => {
    (getStripeInstance as jest.Mock).mockImplementation(() => ({
      paymentIntents: {
        create: mockStripePaymentIntentsCreate,
      },
    }));
    mockStripePaymentIntentsCreate.mockResolvedValue({
      id: 'pi_integration_123',
      client_secret: 'pi_integration_123_secret_abc',
      amount: 5000,
      currency: 'usd',
    });

    await prisma.appConfig.create({
      data: {
        id: 'global',
        partner1Name: 'Alex',
        partner2Name: 'Taylor',
        registryGiftAccessTier: 'INVITED_HOUSEHOLDS',
        shippingDisclosureTier: 'POST_CLAIM_ONLY',
      },
    });

    const media = await prisma.media.create({
      data: { id: 'media-pi-tier', url: '/images/fund.jpg' },
    });
    const cashFund = await prisma.registryItem.create({
      data: {
        id: 'item-pi-tier-fund',
        name: 'Honeymoon Dinner Fund',
        description: 'Candlelit dinner',
        price: 300,
        category: 'Honeymoon',
        imageId: media.id,
        itemType: 'CASH_FUND',
        isGroupGift: true,
      },
    });

    const guestToken = await signGuestToken({ guest: true });

    // 1. Tier 2 passcode-only guest receives HTTP 403 before Stripe resolution (even when Stripe is unconfigured)
    (getStripeInstance as jest.Mock).mockImplementationOnce(() => {
      throw new Error('Card checkout is not configured on this deployment.');
    });
    const blockedPasscodeRes = await paymentIntentPOST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `guest_auth=${guestToken}`,
        },
        body: JSON.stringify({
          itemId: cashFund.id,
          amount: 50,
          name: 'Passcode Guest',
          email: 'passcode@example.com',
        }),
      })
    );
    expect(blockedPasscodeRes.status).toBe(403);
    const blockedBody = await blockedPasscodeRes.json();
    expect(blockedBody.error?.message ?? blockedBody.error).toMatch(/household invitation code/i);
    expect(getStripeInstance).not.toHaveBeenCalled();
    expect(mockStripePaymentIntentsCreate).not.toHaveBeenCalled();

    // Clear the unused mockImplementationOnce above so subsequent authorized calls use the default mock client
    (getStripeInstance as jest.Mock).mockReset();
    (getStripeInstance as jest.Mock).mockImplementation(() => ({
      paymentIntents: {
        create: mockStripePaymentIntentsCreate,
      },
    }));

    // 2. Tier 3 verified household guest passes authz and creates a PaymentIntent
    const inviteRow = await prisma.invitationCode.create({
      data: {
        id: 'inv-pi-household-1',
        code: 'RIVERA27',
        guestName: 'Elena Rivera',
      },
    });
    (getGuestInviteSession as jest.Mock).mockResolvedValueOnce({
      code: inviteRow.code,
      guestName: inviteRow.guestName,
    });

    const householdRes = await paymentIntentPOST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `guest_auth=${guestToken}`,
        },
        body: JSON.stringify({
          itemId: cashFund.id,
          amount: 50,
          name: 'Elena Rivera',
          email: 'elena@example.com',
        }),
      })
    );
    expect(householdRes.status).toBe(200);
    expect(mockStripePaymentIntentsCreate).toHaveBeenCalledTimes(1);
    expect(mockStripePaymentIntentsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          invitationCode: 'RIVERA27',
        }),
      })
    );

    // 3. Admin passes authz and creates a PaymentIntent without a household session
    (isAdminRequest as jest.Mock).mockResolvedValueOnce(true);

    const adminRes = await paymentIntentPOST(
      new NextRequest('http://localhost:3000/api/registry/payment-intent', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          itemId: cashFund.id,
          amount: 50,
          name: 'Admin Tester',
          email: 'admin@example.com',
        }),
      })
    );
    expect(adminRes.status).toBe(200);
    expect(mockStripePaymentIntentsCreate).toHaveBeenCalledTimes(2);
  });

  it('enforces configurable maxPendingReservations only on RESERVED PHYSICAL items, exempts cash/experience funds, returns /guest/claim on 429, and manages multi-item Claim Hub safely', async () => {
    const sendEmailSpy = jest
      .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
      .mockResolvedValue({ success: true });

    try {
      await prisma.appConfig.create({
        data: {
          id: 'global',
          partner1Name: 'Alex',
          partner2Name: 'Taylor',
          shippingRecipientName: 'Alex & Taylor',
          shippingAddressLine1: '88 Harbor View Dr',
          shippingCity: 'Astoria',
          shippingState: 'OR',
          shippingZip: '97103',
          shippingCountry: 'United States',
          defaultPaymentHandleType: 'Venmo',
          defaultPaymentHandle: '@alex-taylor',
          registryGiftAccessTier: 'PASSCODE_GUESTS',
          shippingDisclosureTier: 'PASSCODE_GUESTS',
          maxPendingReservations: 2,
        },
      });

      const invite = await prisma.invitationCode.create({
        data: {
          id: 'inv-hub-family',
          code: 'FAMILY27',
          guestName: 'Aunt Clara',
        },
      });
      const otherInvite = await prisma.invitationCode.create({
        data: {
          id: 'inv-other-family',
          code: 'OTHER27',
          guestName: 'Uncle Bob',
        },
      });

      const media = await prisma.media.create({
        data: { id: 'media-hub-items', url: '/images/gift.jpg' },
      });

      const [phys1, phys2, phys3, cashFund, expFund] = await Promise.all([
        prisma.registryItem.create({
          data: {
            id: 'hub-phys-1',
            name: 'Linen Duvet Set',
            description: 'Belgian flax linen',
            price: 240,
            category: 'Bedroom',
            imageId: media.id,
            itemType: 'PHYSICAL',
            vendorUrl: 'https://retailer.example.com/duvet',
          },
        }),
        prisma.registryItem.create({
          data: {
            id: 'hub-phys-2',
            name: 'Stoneware Dinnerware',
            description: '16-piece ceramic set',
            price: 180,
            category: 'Dining',
            imageId: media.id,
            itemType: 'PHYSICAL',
            vendorUrl: 'https://retailer.example.com/stoneware',
          },
        }),
        prisma.registryItem.create({
          data: {
            id: 'hub-phys-3',
            name: 'Walnut Cutting Board',
            description: 'End-grain butcher block',
            price: 95,
            category: 'Kitchen',
            imageId: media.id,
            itemType: 'PHYSICAL',
            vendorUrl: 'https://retailer.example.com/board',
          },
        }),
        prisma.registryItem.create({
          data: {
            id: 'hub-cash-fund',
            name: 'First Home Down Payment Fund',
            description: 'Help us plant roots',
            price: 2000,
            category: 'Cash Fund',
            imageId: media.id,
            itemType: 'CASH_FUND',
            isGroupGift: true,
          },
        }),
        prisma.registryItem.create({
          data: {
            id: 'hub-exp-fund',
            name: 'Amalfi Cooking Class',
            description: 'Handmade pasta lesson',
            price: 300,
            category: 'Experiences',
            imageId: media.id,
            itemType: 'EXPERIENCE_FUND',
            isGroupGift: true,
          },
        }),
      ]);

      // Seed another household's hold to prove zero cross-visitor leakage
      const otherPhys = await prisma.registryItem.create({
        data: {
          id: 'hub-other-phys',
          name: 'Secret Blender',
          description: 'Other guest hold',
          price: 150,
          category: 'Kitchen',
          imageId: media.id,
          itemType: 'PHYSICAL',
          vendorUrl: 'https://retailer.example.com/blender',
        },
      });
      await prisma.contributor.create({
        data: {
          id: 'contrib-other-household',
          registryItem: { connect: { id: otherPhys.id } },
          invitationCode: { connect: { id: otherInvite.id } },
          name: 'Uncle Bob',
          amount: 150,
          status: 'RESERVED',
        },
      });

      const guestToken = await signGuestToken({ guest: true });
      (getGuestInviteSession as jest.Mock).mockResolvedValue({
        code: invite.code,
        guestName: invite.guestName,
      });

      // Pre-existing RESERVED cash/experience fund transfers must NOT count toward physical hold quota
      const fundRes1 = await contributePOST(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `guest_auth=${guestToken}`,
          },
          body: JSON.stringify({
            itemId: cashFund.id,
            name: 'Aunt Clara',
            amount: 100,
          }),
        })
      );
      expect(fundRes1.status).toBe(200);

      // Claim 2 physical items up to maxPendingReservations=2
      const claim1Res = await contributePOST(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `guest_auth=${guestToken}`,
          },
          body: JSON.stringify({
            itemId: phys1.id,
            name: 'Aunt Clara',
            amount: 240,
          }),
        })
      );
      expect(claim1Res.status).toBe(200);
      const claim1Json = await claim1Res.json();

      const claim2Res = await contributePOST(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `guest_auth=${guestToken}`,
          },
          body: JSON.stringify({
            itemId: phys2.id,
            name: 'Aunt Clara',
            amount: 180,
          }),
        })
      );
      expect(claim2Res.status).toBe(200);
      const claim2Json = await claim2Res.json();

      // 3rd physical item exceeds maxPendingReservations=2 -> 429 with direct /guest/claim link
      const claim3BlockedRes = await contributePOST(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `guest_auth=${guestToken}`,
          },
          body: JSON.stringify({
            itemId: phys3.id,
            name: 'Aunt Clara',
            amount: 95,
          }),
        })
      );
      expect(claim3BlockedRes.status).toBe(429);
      const claim3BlockedJson = await claim3BlockedRes.json();
      expect(claim3BlockedJson.error.message ?? claim3BlockedJson.error).toContain('/guest/claim');

      // Experience fund transfer STILL succeeds even when physical holds are full!
      const expFundRes = await contributePOST(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `guest_auth=${guestToken}`,
          },
          body: JSON.stringify({
            itemId: expFund.id,
            name: 'Aunt Clara',
            amount: 120,
          }),
        })
      );
      expect(expFundRes.status).toBe(200);

      // SECURITY GUARDRAIL: Shared guest_auth cookie ALONE (without guest_invite_session or signed token) MUST NEVER list holds!
      (getGuestInviteSession as jest.Mock).mockResolvedValueOnce(null);
      const sharedPasscodeOnlyHubRes = await claimGET(
        new NextRequest('http://localhost:3000/api/registry/claim?hub=1', {
          headers: { cookie: `guest_auth=${guestToken}` },
        })
      );
      expect(sharedPasscodeOnlyHubRes.status).toBe(400);
      expect(sharedPasscodeOnlyHubRes.headers.get('cache-control')).toBe('private, no-store');
      expect(sharedPasscodeOnlyHubRes.headers.get('vary')).toContain('Cookie');
      const sharedPasscodeOnlyBody = await sharedPasscodeOnlyHubRes.json();
      expect(JSON.stringify(sharedPasscodeOnlyBody)).not.toContain('Secret Blender');
      expect(JSON.stringify(sharedPasscodeOnlyBody)).not.toContain('Linen Duvet Set');

      // Scanner-safe GET /api/registry/claim?hub=1 with verified guest_invite_session returns Aunt Clara's holds ONLY and mutates nothing
      sendEmailSpy.mockClear();
      const hubGetRes = await claimGET(
        new NextRequest('http://localhost:3000/api/registry/claim?hub=1', {
          headers: { cookie: `guest_auth=${guestToken}` },
        })
      );
      expect(hubGetRes.status).toBe(200);
      expect(hubGetRes.headers.get('cache-control')).toBe('private, no-store');
      expect(hubGetRes.headers.get('vary')).toContain('Cookie');
      const hubGetJson = await hubGetRes.json();
      expect(hubGetJson.data.maxPendingReservations).toBe(2);
      expect(hubGetJson.data.coupleNames).toBe('Alex & Taylor');
      expect(hubGetJson.data.shippingAddress?.addressLine1).toBe('88 Harbor View Dr');
      const holdItemNames = hubGetJson.data.holds.map((h: { itemName: string }) => h.itemName);
      expect(holdItemNames).toEqual(
        expect.arrayContaining(['Linen Duvet Set', 'Stoneware Dinnerware'])
      );
      expect(holdItemNames).not.toContain('Secret Blender');
      expect(sendEmailSpy).not.toHaveBeenCalled();

      // Query-string bearer tokens on GET /api/registry/claim must be rejected (400) and never cached
      const token1 = claim1Json.data.claimActions.confirmToken as string;
      const token2 = claim2Json.data.claimActions.confirmToken as string;
      const cancelToken2 = claim2Json.data.claimActions.cancelToken as string;

      const rejectedQueryTokenRes = await claimGET(
        new NextRequest(
          `http://localhost:3000/api/registry/claim?token=${encodeURIComponent(token1)}`
        )
      );
      expect(rejectedQueryTokenRes.status).toBe(400);
      expect(rejectedQueryTokenRes.headers.get('cache-control')).toBe('private, no-store');
      expect(rejectedQueryTokenRes.headers.get('vary')).toContain('Cookie');

      const rejectedQueryHubTokensRes = await claimGET(
        new NextRequest(
          `http://localhost:3000/api/registry/claim?hub=1&token=${encodeURIComponent(token1)}&tokens=${encodeURIComponent(token2)}`
        )
      );
      expect(rejectedQueryHubTokensRes.status).toBe(400);
      expect(rejectedQueryHubTokensRes.headers.get('cache-control')).toBe('private, no-store');
      expect(rejectedQueryHubTokensRes.headers.get('vary')).toContain('Cookie');

      // Token-based multi-item lookup via POST { action: 'preview', hub: true, token, tokens } works without guest_invite_session
      (getGuestInviteSession as jest.Mock).mockResolvedValueOnce(null);

      const tokenHubRes = await claimPOST(
        new NextRequest('http://localhost:3000/api/registry/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'preview',
            hub: true,
            token: token1,
            tokens: [token2],
          }),
        })
      );
      expect(tokenHubRes.status).toBe(200);
      expect(tokenHubRes.headers.get('cache-control')).toBe('private, no-store');
      expect(tokenHubRes.headers.get('vary')).toContain('Cookie');
      const tokenHubJson = await tokenHubRes.json();
      expect(tokenHubJson.data.holds).toHaveLength(2);

      // 25-token Claim Hub load with household session executes <= 4 Prisma queries and preserves ordering
      const verifiedClaim1 = await verifyContributorActionToken(token1, 'confirm');
      const verifiedClaim2 = await verifyContributorActionToken(token2, 'confirm');
      const fundContributor = await prisma.contributor.findFirstOrThrow({
        where: { invitationCodeId: invite.id, registryItemId: cashFund.id, status: 'RESERVED' },
      });
      const expContributor = await prisma.contributor.findFirstOrThrow({
        where: { invitationCodeId: invite.id, registryItemId: expFund.id, status: 'RESERVED' },
      });
      // Assign distinct deterministic timestamps to Aunt Clara's household holds
      await Promise.all([
        prisma.contributor.update({
          where: { id: verifiedClaim1!.contributorId },
          data: { date: new Date('2026-06-01T10:00:00.000Z') },
        }),
        prisma.contributor.update({
          where: { id: verifiedClaim2!.contributorId },
          data: { date: new Date('2026-06-04T10:00:00.000Z') },
        }),
        prisma.contributor.update({
          where: { id: fundContributor.id },
          data: { date: new Date('2026-06-03T10:00:00.000Z') },
        }),
        prisma.contributor.update({
          where: { id: expContributor.id },
          data: { date: new Date('2026-06-02T10:00:00.000Z') },
        }),
      ]);

      // Seed 23 device-stored extra holds (22 RESERVED + 1 CONFIRMED) without invitationCodeId so Aunt Clara's quota stays untouched
      const extraHoldIds: string[] = [];
      const extraTokensList: string[] = [
        token2, // overlaps with household hold -> deduplicated under household section
      ];
      for (let idx = 1; idx <= 23; idx += 1) {
        const extraId = `contrib-hub-extra-${String(idx).padStart(2, '0')}`;
        const status = idx === 23 ? 'CONFIRMED' : 'RESERVED';
        await prisma.contributor.create({
          data: {
            id: extraId,
            registryItem: { connect: { id: idx % 2 === 0 ? cashFund.id : expFund.id } },
            name: `Device Hold ${idx}`,
            amount: 10 + idx,
            status,
            date: new Date(Date.UTC(2026, 4, idx, 12, 0, 0)),
          },
        });
        if (status === 'RESERVED') {
          extraHoldIds.push(extraId);
        }
        extraTokensList.push(
          await signContributorActionToken({ contributorId: extraId, action: 'confirm' })
        );
      }
      // 25th extra token is a duplicate of extra #1
      extraTokensList.push(extraTokensList[1]);
      expect(extraTokensList).toHaveLength(25);

      const queryTracker = trackPrismaQueries();
      try {
        const batchedHubRes = await claimPOST(
          new NextRequest('http://localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie: `guest_auth=${guestToken}`,
            },
            body: JSON.stringify({
              action: 'preview',
              hub: true,
              token: token1,
              tokens: extraTokensList,
            }),
          })
        );
        expect(batchedHubRes.status).toBe(200);
        expect(batchedHubRes.headers.get('cache-control')).toBe('private, no-store');
        expect(batchedHubRes.headers.get('vary')).toContain('Cookie');
        const batchedHubJson = await batchedHubRes.json();

        expect(queryTracker.calls.length).toBeLessThanOrEqual(4);
        expect(queryTracker.calls).not.toContain('contributor.findUnique');
        expect(queryTracker.calls).not.toContain('registryItem.findUnique');

        const expectedOrder = [
          verifiedClaim1!.contributorId, // primaryToken first (even though oldest household date)
          verifiedClaim2!.contributorId, // household RESERVED date desc (2026-06-04)
          fundContributor.id, // household RESERVED date desc (2026-06-03)
          expContributor.id, // household RESERVED date desc (2026-06-02)
          ...extraHoldIds, // RESERVED extraTokens in supplied token order (CONFIRMED #23 excluded, duplicates deduplicated)
        ];
        expect(
          batchedHubJson.data.holds.map((h: { contributorId: string }) => h.contributorId)
        ).toEqual(expectedOrder);
        expect(batchedHubJson.data.selectedContributorId).toBe(verifiedClaim1!.contributorId);
      } finally {
        queryTracker.restore();
      }

      // Confirm hold 1 with retailerOrderNumber, carrier, and trackingNumber
      const confirm1Res = await claimPOST(
        new NextRequest('http://localhost:3000/api/registry/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token: token1,
            retailerOrderNumber: 'ORD-99281',
            carrier: 'UPS',
            trackingNumber: '1Z999AA10123456784',
          }),
        })
      );
      expect(confirm1Res.status).toBe(200);
      expect(confirm1Res.headers.get('cache-control')).toBe('private, no-store');
      expect(confirm1Res.headers.get('vary')).toContain('Cookie');

      const verifiedToken1 = await verifyContributorActionToken(token1, 'confirm');
      const updatedContrib1 = await prisma.contributor.findUniqueOrThrow({
        where: { id: verifiedToken1!.contributorId },
      });
      expect(updatedContrib1.status).toBe('CONFIRMED');
      expect(updatedContrib1.retailerOrderNumber).toBe('ORD-99281');
      expect(updatedContrib1.carrier).toBe('UPS');
      expect(updatedContrib1.trackingNumber).toBe('1Z999AA10123456784');

      // Release hold 2 via signed cancel token -> frees physical hold slot so phys3 can now be reserved!
      const cancel2Res = await claimPOST(
        new NextRequest('http://localhost:3000/api/registry/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: cancelToken2 }),
        })
      );
      expect(cancel2Res.status).toBe(200);
      expect(cancel2Res.headers.get('cache-control')).toBe('private, no-store');
      expect(cancel2Res.headers.get('vary')).toContain('Cookie');

      const claim3AllowedRes = await contributePOST(
        new NextRequest('http://localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `guest_auth=${guestToken}`,
          },
          body: JSON.stringify({
            itemId: phys3.id,
            name: 'Aunt Clara',
            amount: 95,
          }),
        })
      );
      expect(claim3AllowedRes.status).toBe(200);
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  it('reuses hydrated requestContext invitations, preserves reopened non-RESERVED primary holds, and returns 404 when a valid primary token lacks a non-sample item', async () => {
    await prisma.appConfig.create({
      data: {
        id: 'global',
        partner1Name: 'Alex',
        partner2Name: 'Taylor',
        registryGiftAccessTier: 'PASSCODE_GUESTS',
        shippingDisclosureTier: 'POST_CLAIM_ONLY',
      },
    });

    const invite = await prisma.invitationCode.create({
      data: {
        id: 'inv-hydrated-hub',
        code: 'HYDRATED27',
        guestName: 'Cousin Sam',
      },
    });
    const media = await prisma.media.create({
      data: { id: 'media-hydrated-hub', url: '/images/gift-2.jpg' },
    });
    const [realItem, sampleItem] = await Promise.all([
      prisma.registryItem.create({
        data: {
          id: 'item-real-hub',
          name: 'Porcelain Teapot',
          description: 'Hand-glazed teapot',
          price: 85,
          category: 'Dining',
          imageId: media.id,
          itemType: 'PHYSICAL',
          isSample: false,
        },
      }),
      prisma.registryItem.create({
        data: {
          id: 'item-sample-hub',
          name: 'Sample Candle',
          description: 'Sample item',
          price: 30,
          category: 'Decor',
          imageId: media.id,
          itemType: 'PHYSICAL',
          isSample: true,
        },
      }),
    ]);

    const confirmedPrimary = await prisma.contributor.create({
      data: {
        id: 'contrib-reopened-confirmed',
        registryItem: { connect: { id: realItem.id } },
        invitationCode: { connect: { id: invite.id } },
        name: 'Cousin Sam',
        amount: 85,
        status: 'CONFIRMED',
      },
    });
    const samplePrimary = await prisma.contributor.create({
      data: {
        id: 'contrib-sample-item',
        registryItem: { connect: { id: sampleItem.id } },
        name: 'Sample Guest',
        amount: 30,
        status: 'RESERVED',
      },
    });

    const confirmedToken = await signContributorActionToken({
      contributorId: confirmedPrimary.id,
      action: 'confirm',
    });
    const sampleToken = await signContributorActionToken({
      contributorId: samplePrimary.id,
      action: 'confirm',
    });

    (getGuestInviteSession as jest.Mock).mockImplementationOnce(async (req: NextRequest) => {
      setHydratedGuestInvitation(
        {
          id: invite.id,
          code: invite.code,
          guestName: invite.guestName,
          householdName: null,
          partyGroup: null,
          partyTags: [],
          email: null,
          plusOneAllocations: 0,
          plusOneFirstName: null,
          plusOneLastName: null,
          savedPlusOneNames: [],
          used: true,
          usedAt: null,
          dietaryNotes: null,
          extraFields: null,
          addressLine1: null,
          addressLine2: null,
          city: null,
          state: null,
          zipCode: null,
          country: null,
          isSample: false,
        },
        req
      );
      return { code: invite.code, guestName: invite.guestName };
    });

    const tracker = trackPrismaQueries();
    try {
      const reopenedRes = await runWithRequestContext(undefined, async () =>
        claimPOST(
          new NextRequest('http://localhost:3000/api/registry/claim', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              action: 'preview',
              hub: true,
              token: confirmedToken,
            }),
          })
        )
      );
      expect(reopenedRes.status).toBe(200);
      expect(reopenedRes.headers.get('cache-control')).toBe('private, no-store');
      expect(reopenedRes.headers.get('vary')).toContain('Cookie');
      const reopenedJson = await reopenedRes.json();
      expect(reopenedJson.data.holds).toHaveLength(1);
      expect(reopenedJson.data.holds[0].contributorId).toBe(confirmedPrimary.id);
      expect(reopenedJson.data.holds[0].status).toBe('CONFIRMED');
      // Hydrated requestContext skips invitationCode.findUnique completely
      expect(tracker.calls).not.toContain('invitationCode.findUnique');
      expect(tracker.calls.length).toBeLessThanOrEqual(4);
    } finally {
      tracker.restore();
    }

    // Valid primaryToken pointing only to a sample item with no other resolved hold returns 404
    (getGuestInviteSession as jest.Mock).mockResolvedValueOnce(null);
    const missingItemRes = await claimPOST(
      new NextRequest('http://localhost:3000/api/registry/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'preview',
          hub: true,
          token: sampleToken,
        }),
      })
    );
    expect(missingItemRes.status).toBe(404);
    expect(missingItemRes.headers.get('cache-control')).toBe('private, no-store');
    expect(missingItemRes.headers.get('vary')).toContain('Cookie');
  });

  it('enforces multi-tenant isolation for contributor action tokens under MULTISITE_ENABLED=true across single-token GET, hub GET, and POST while preserving single-site mode', async () => {
    const originalMultisite = process.env.MULTISITE_ENABLED;
    const originalAllowedHosts = process.env.ALLOWED_HOSTS;
    const sendEmailSpy = jest
      .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
      .mockResolvedValue({ success: true });

    try {
      process.env.MULTISITE_ENABLED = 'true';
      process.env.ALLOWED_HOSTS = 'localhost,127.0.0.1,*.localhost';

      await prisma.appConfig.createMany({
        data: [
          {
            id: 'site-tenant-a',
            subdomain: 'tenant-a',
            partner1Name: 'Alice',
            partner2Name: 'Aaron',
            registryGiftAccessTier: 'PASSCODE_GUESTS',
            shippingDisclosureTier: 'POST_CLAIM_ONLY',
            defaultPaymentHandleType: 'Venmo',
            defaultPaymentHandle: '@tenant-a-venmo',
            shippingRecipientName: 'Alice & Aaron',
            shippingAddressLine1: '100 Tenant A Lane',
            shippingCity: 'Austin',
            shippingState: 'TX',
            shippingZip: '78701',
            shippingCountry: 'USA',
            shippingDeliveryNotes: 'Leave on Tenant A porch',
          },
          {
            id: 'site-tenant-b',
            subdomain: 'tenant-b',
            partner1Name: 'Bob',
            partner2Name: 'Blair',
            registryGiftAccessTier: 'PASSCODE_GUESTS',
            shippingDisclosureTier: 'POST_CLAIM_ONLY',
            defaultPaymentHandleType: 'Zelle',
            defaultPaymentHandle: 'bob@tenant-b.test',
            shippingRecipientName: 'Bob & Blair',
            shippingAddressLine1: '200 Secret Tenant B Blvd',
            shippingCity: 'Boston',
            shippingState: 'MA',
            shippingZip: '02101',
            shippingCountry: 'USA',
            shippingDeliveryNotes: 'Secret B gate code 9999',
          },
        ],
      });

      const media = await prisma.media.create({
        data: { id: 'media-mt-claim', url: '/images/gift-mt.jpg' },
      });
      const item = await prisma.registryItem.create({
        data: {
          id: 'item-mt-claim',
          name: 'Stand Mixer',
          description: 'Artisan stand mixer',
          price: 250,
          quantity: 1,
          category: 'Kitchen',
          imageId: media.id,
          itemType: 'PHYSICAL',
          isSample: false,
        },
      });

      const tenantAGuestToken = await signGuestToken({
        guest: true,
        siteId: 'site-tenant-a',
        subdomain: 'tenant-a',
      });

      // 1. Mint confirmToken via POST /api/registry/contribute on tenant-a.localhost
      const contributeRes = await contributePOST(
        new NextRequest('http://tenant-a.localhost:3000/api/registry/contribute', {
          method: 'POST',
          headers: {
            host: 'tenant-a.localhost:3000',
            'content-type': 'application/json',
            cookie: `guest_auth=${tenantAGuestToken}`,
          },
          body: JSON.stringify({
            itemId: item.id,
            name: 'Tenant A Guest',
            email: 'guest-a@example.test',
            amount: 250,
            unitCount: 1,
          }),
        })
      );
      expect(contributeRes.status).toBe(200);
      const contributeJson = await contributeRes.json();
      const confirmToken = contributeJson.data.claimActions?.confirmToken as string;
      expect(typeof confirmToken).toBe('string');

      // 2. Single-token POST preview: tenant-a returns 200, tenant-b returns 401
      const getARes = await claimPOST(
        new NextRequest('http://tenant-a.localhost:3000/api/registry/claim', {
          method: 'POST',
          headers: {
            host: 'tenant-a.localhost:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ action: 'preview', token: confirmToken }),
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
          body: JSON.stringify({ action: 'preview', token: confirmToken }),
        })
      );
      expect(getBRes.status).toBe(401);
      const getBText = JSON.stringify(await getBRes.json());
      expect(getBText).not.toContain('200 Secret Tenant B Blvd');
      expect(getBText).not.toContain('bob@tenant-b.test');
      expect(getBText).not.toContain('Secret B gate code 9999');

      // 3. Hub POST preview: tenant-a returns 200, tenant-b returns 401
      const hubARes = await claimPOST(
        new NextRequest('http://tenant-a.localhost:3000/api/registry/claim', {
          method: 'POST',
          headers: {
            host: 'tenant-a.localhost:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ action: 'preview', hub: true, token: confirmToken }),
        })
      );
      expect(hubARes.status).toBe(200);
      const hubAJson = await hubARes.json();
      expect(hubAJson.data.coupleNames).toBe('Alice & Aaron');
      expect(hubAJson.data.holds).toHaveLength(1);

      const hubBRes = await claimPOST(
        new NextRequest('http://tenant-b.localhost:3000/api/registry/claim', {
          method: 'POST',
          headers: {
            host: 'tenant-b.localhost:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ action: 'preview', hub: true, token: confirmToken }),
        })
      );
      expect(hubBRes.status).toBe(401);
      const hubBText = JSON.stringify(await hubBRes.json());
      expect(hubBText).not.toContain('Bob & Blair');
      expect(hubBText).not.toContain('200 Secret Tenant B Blvd');

      // 4. POST mutation: tenant-b returns 401 and leaves status RESERVED; tenant-a returns 200 and CONFIRMS
      const postBRes = await claimPOST(
        new NextRequest('http://tenant-b.localhost:3000/api/registry/claim', {
          method: 'POST',
          headers: {
            host: 'tenant-b.localhost:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ token: confirmToken }),
        })
      );
      expect(postBRes.status).toBe(401);

      const verifiedOnA = await verifyContributorActionToken(
        confirmToken,
        'confirm',
        new NextRequest('http://tenant-a.localhost:3000/api/registry/claim', {
          headers: { host: 'tenant-a.localhost:3000' },
        })
      );
      expect(verifiedOnA).not.toBeNull();
      const beforeConfirm = await prisma.contributor.findUniqueOrThrow({
        where: { id: verifiedOnA!.contributorId },
      });
      expect(beforeConfirm.status).toBe('RESERVED');

      const postARes = await claimPOST(
        new NextRequest('http://tenant-a.localhost:3000/api/registry/claim', {
          method: 'POST',
          headers: {
            host: 'tenant-a.localhost:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ token: confirmToken }),
        })
      );
      expect(postARes.status).toBe(200);
      const afterConfirm = await prisma.contributor.findUniqueOrThrow({
        where: { id: verifiedOnA!.contributorId },
      });
      expect(afterConfirm.status).toBe('CONFIRMED');

      // 5. Single-site mode (MULTISITE_ENABLED=false) continues to work unchanged
      process.env.MULTISITE_ENABLED = 'false';
      await prisma.appConfig.create({
        data: {
          id: 'global',
          partner1Name: 'Global',
          partner2Name: 'Couple',
          registryGiftAccessTier: 'PASSCODE_GUESTS',
          shippingDisclosureTier: 'POST_CLAIM_ONLY',
        },
      });
      const singleSiteRes = await claimPOST(
        new NextRequest('http://localhost:3000/api/registry/claim', {
          method: 'POST',
          headers: {
            host: 'localhost:3000',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ action: 'preview', token: confirmToken }),
        })
      );
      expect(singleSiteRes.status).toBe(200);
    } finally {
      sendEmailSpy.mockRestore();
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
