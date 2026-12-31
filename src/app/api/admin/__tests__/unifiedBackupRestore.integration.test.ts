/** @jest-environment node */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

import { NextRequest } from 'next/server';
import { getPgPool, prisma } from '@/lib/prisma';
import {
  buildBackupTruncateSql,
  buildTieredBackupInsertQueries,
} from '@/lib/backupPersistence';
import { GET as exportBackup } from '../maintenance/export/route';
import { POST as importBackup } from '../maintenance/import/route';
import { POST as restoreVersion } from '../versions/[id]/restore/route';
import { isAdminRequest } from '@/core/auth/auth.server';
import { DEFAULT_MODULE_CONFIG } from '@/lib/modules';

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

const mockIsAdminRequest = isAdminRequest as jest.MockedFunction<
  typeof isAdminRequest
>;

async function wipeAllTables() {
  await prisma.$transaction([
    prisma.broadcastRecipient.deleteMany(),
    prisma.broadcastMessage.deleteMany(),
    prisma.subEventRsvp.deleteMany(),
    prisma.subEventAccess.deleteMany(),
    prisma.subEvent.deleteMany(),
    prisma.contributor.deleteMany(),
    prisma.registryItem.deleteMany(),
    prisma.externalRegistry.deleteMany(),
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

describe('Unified 15-Model Backup, Restore & Rollback PostgreSQL Integration', () => {
  beforeEach(async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    await wipeAllTables();
  });

  afterAll(async () => {
    await wipeAllTables();
    await prisma.$disconnect();
  });

  it('round-trips all 15 Prisma models across export and clean restore while redacting and preserving provider secrets', async () => {
    await prisma.appConfig.create({
      data: {
        id: 'global',
        partner1Name: 'Alex',
        partner2Name: 'Taylor',
        brideName: 'Alex',
        groomName: 'Taylor',
        weddingDate: new Date('2026-09-19T16:00:00.000Z'),
        baseUrl: 'https://wedding.example.com',
        venueName: 'Conservatory Hall',
        venueAddress: '100 Park Ave',
        venueCity: 'Chicago',
        venueState: 'IL',
        venueZip: '60601',
        latitude: 41.88,
        longitude: -87.63,
        contactEmail: 'hosts@example.com',
        brandMonogram: 'A&T',
        brandLogoUrl: '/images/logo.svg',
        brandLogoAlt: 'Couple monogram logo',
        heroImageUrl: '/images/hero.jpg',
        heroImageAlt: 'Garden terrace',
        brandWatermarkUrl: '/images/watermark.svg',
        brandWatermarkAlt: 'Botanical crest',
        badgeGraphicUrl: '/images/badge.svg',
        badgeGraphicAlt: 'Seal',
        colorPrimary: '#2F5233',
        colorSecondary: '#B17457',
        themePreset: 'editorial',
        themeTokens: { '--color-surface': '#FAF7F2' },
        layoutContainerMaxWidth: '72rem',
        layoutGridGap: '2rem',
        layoutCardPadding: '2.25rem',
        layoutBorderRadius: '0.75rem',
        modules: { ...DEFAULT_MODULE_CONFIG, weather: false, gallery: false },
        timezone: 'America/Chicago',
        showCountdown: true,
        showAddToCalendar: true,
        emailProvider: 'smtp',
        smtpHost: 'smtp.example.com',
        smtpPort: 587,
        smtpUser: 'wedding-mailer',
        smtpPass: 'super-secret-smtp-pass',
        smtpFrom: 'invites@example.com',
        smtpSecure: true,
        resendApiKey: 're_live_secret_key',
        resendFrom: 'updates@example.com',
        sendgridApiKey: 'SG.live_secret_key',
        sendgridFrom: 'rsvp@example.com',
        smsProvider: 'twilio',
        twilioAccountSid: `AC${'0123456789ABCDEF'.repeat(2)}`,
        twilioAuthToken: 'twilio-live-secret-token',
        twilioFromNumber: '+15550001111',
        broadcastBatchSize: 25,
        broadcastBatchDelayMs: 500,
      },
    });

    await prisma.contentNode.create({
      data: {
        id: 'node-faq-1',
        type: 'FAQ',
        tags: ['Homepage', 'FAQ'],
        data: {
          question: 'Is parking available?',
          answer: 'Complimentary valet at main gate.',
        },
      },
    });

    await prisma.media.create({
      data: {
        id: 'media-1',
        url: '/images/venue.jpg',
        altText: 'Conservatory exterior',
        isDecorative: false,
      },
    });

    await prisma.seatingTable.create({
      data: {
        id: 'table-1',
        name: 'Garden Table 1',
        shape: 'round',
        capacity: 10,
        x: 120,
        y: 240,
      },
    });

    // Seed 105 guests to exercise >100 row chunked cursor pagination in export
    const guestRows = Array.from({ length: 105 }, (_, idx) => ({
      id: `guest-${String(idx + 1).padStart(3, '0')}`,
      code: `INV-${String(idx + 1).padStart(3, '0')}`,
      guestName: `Guest ${idx + 1}`,
      email: `guest${idx + 1}@example.com`,
      dietaryNotes: idx === 0 ? 'Gluten-free' : null,
      plusOneAllocations: idx === 0 ? 1 : 0,
      partyTags: idx === 0 ? ['family', 'rehearsal'] : ['friends'],
      extraFields: idx === 0 ? { shuttleNeeded: true } : undefined,
      tableId: idx < 8 ? 'table-1' : null,
      seatNumber: idx < 8 ? idx + 1 : null,
    }));
    await prisma.invitationCode.createMany({ data: guestRows });

    await prisma.weddingPartyMember.create({
      data: {
        id: 'wp-1',
        name: 'Morgan Rivera',
        role: 'Best Person',
        side: 'BRIDE',
        bio: 'College roommate and lifelong friend.',
        photoId: 'media-1',
        order: 1,
      },
    });

    await prisma.attraction.create({
      data: {
        id: 'attr-hotel-1',
        name: 'Parkview Suites',
        description: 'Preferred guest hotel block.',
        imageId: 'media-1',
        category: 'Hotel',
        website: 'https://parkview.example.com',
        directions: 'Two blocks north of the conservatory.',
        latitude: 41.885,
        longitude: -87.628,
        isVisible: true,
        promoCode: 'ATWED26',
        bookingUrl: 'https://parkview.example.com/group',
        roomRate: '$199/night',
        cutoffDate: '2026-08-15',
        shuttleInfo: 'Continuous loop from 3:30 PM to midnight.',
      },
    });

    await prisma.registryItem.create({
      data: {
        id: 'reg-item-1',
        itemType: 'CASH_FUND',
        name: 'Honeymoon Rail Pass',
        description: 'Scenic train journey across the Alps.',
        category: 'Experiences',
        price: 300,
        imageId: 'media-1',
        quantity: 1,
        isGroupGift: true,
        amountContributed: 150,
      },
    });

    // Guest gift linked to InvitationCode via Contributor.invitationCodeId
    await prisma.contributor.create({
      data: {
        id: 'contrib-guest-1',
        name: 'Guest 1',
        email: 'guest1@example.com',
        amount: 150,
        coverFee: true,
        feeAmount: 4.65,
        message: 'Have an unforgettable trip!',
        thankYouStatus: 'Sent',
        thankYouSentAt: new Date('2026-09-25T10:00:00.000Z'),
        thankYouNote: 'Thank you so much for celebrating with us!',
        registryItemId: 'reg-item-1',
        invitationCodeId: 'guest-001',
      },
    });

    await prisma.subEvent.create({
      data: {
        id: 'subevent-1',
        title: 'Rehearsal Dinner',
        description: 'Private family dinner.',
        startTime: new Date('2026-09-18T23:00:00.000Z'),
        endTime: new Date('2026-09-19T02:00:00.000Z'),
        locationName: 'Bistro Salon',
        location: '55 State St',
        category: 'dinner',
        isPrivate: true,
      },
    });

    await prisma.subEventAccess.create({
      data: {
        id: 'access-1',
        subEventId: 'subevent-1',
        invitationCodeId: 'guest-001',
      },
    });

    await prisma.subEventRsvp.create({
      data: {
        id: 'rsvp-1',
        subEventId: 'subevent-1',
        invitationCodeId: 'guest-001',
        status: 'attending',
        plusOneCount: 1,
        dietaryNotes: 'Gluten-free',
      },
    });

    await prisma.broadcastMessage.create({
      data: {
        id: 'bcast-1',
        channel: 'EMAIL',
        subject: 'Weekend Arrival Details',
        body: 'Shuttle boarding begins at 3:30 PM.',
        targetFilters: { tags: ['family'] },
        status: 'SENT',
        totalRecipients: 1,
        sentCount: 1,
        sentAt: new Date('2026-09-10T15:00:00.000Z'),
      },
    });

    await prisma.broadcastRecipient.create({
      data: {
        id: 'recip-1',
        broadcastId: 'bcast-1',
        invitationCodeId: 'guest-001',
        guestName: 'Guest 1',
        destination: 'guest1@example.com',
        status: 'SENT',
        sentAt: new Date('2026-09-10T15:00:01.000Z'),
      },
    });

    await prisma.snapshotVersion.create({
      data: {
        id: 'snap-1',
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          id: 'global',
          partner1Name: 'Alex',
          smtpPass: 'should-be-redacted-in-snapshot',
          multisiteEnabled: true,
        },
        author: 'Admin',
      },
    });

    // 1. Export full v2.0 backup
    const exportRes = await exportBackup(
      new NextRequest('http://localhost/api/admin/maintenance/export'),
    );
    expect(exportRes.status).toBe(200);
    const exportedJson = await readStreamResponseJson(exportRes);

    expect(exportedJson.version).toBe('2.0');
    expect(exportedJson.schemaVersion).toBe('2.0');
    expect(exportedJson.invitationCode).toHaveLength(105);
    expect(exportedJson.seatingTable).toHaveLength(1);
    expect(exportedJson.subEvent).toHaveLength(1);
    expect(exportedJson.subEventAccess).toHaveLength(1);
    expect(exportedJson.subEventRsvp).toHaveLength(1);
    expect(exportedJson.broadcastMessage).toHaveLength(1);
    expect(exportedJson.broadcastRecipient).toHaveLength(1);
    expect(exportedJson.snapshotVersion).toHaveLength(1);

    // Zero virtual DTO keys and zero raw provider secrets in exported payload
    const exportedCfg = exportedJson.appConfig[0];
    expect(exportedCfg.multisiteEnabled).toBeUndefined();
    expect(exportedCfg.typographyScale).toBeUndefined();
    expect(exportedCfg.modules).toEqual({
      ...DEFAULT_MODULE_CONFIG,
      weather: false,
      gallery: false,
    });
    expect(exportedCfg.smtpPass).toBeUndefined();
    expect(exportedCfg.resendApiKey).toBeUndefined();
    expect(exportedCfg.sendgridApiKey).toBeUndefined();
    expect(exportedCfg.twilioAuthToken).toBeUndefined();
    expect(exportedCfg.smtpHost).toBe('smtp.example.com');
    expect(exportedCfg.twilioAccountSid).toBe(`AC${'0123456789ABCDEF'.repeat(2)}`);
    expect(exportedCfg.layoutContainerMaxWidth).toBe('72rem');
    expect(exportedCfg.brandLogoUrl).toBe('/images/logo.svg');
    expect(exportedJson.snapshotVersion[0].data.smtpPass).toBeUndefined();
    expect(
      exportedJson.snapshotVersion[0].data.multisiteEnabled,
    ).toBeUndefined();

    // 2. Wipe database completely and perform clean restore into empty DB
    await wipeAllTables();

    const cleanImportRes = await importBackup(
      new NextRequest('http://localhost/api/admin/maintenance/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(exportedJson),
      }),
    );
    expect(cleanImportRes.status).toBe(200);

    expect(await prisma.invitationCode.count()).toBe(105);
    expect(await prisma.seatingTable.count()).toBe(1);
    expect(await prisma.subEvent.count()).toBe(1);
    expect(await prisma.subEventAccess.count()).toBe(1);
    expect(await prisma.subEventRsvp.count()).toBe(1);
    expect(await prisma.broadcastMessage.count()).toBe(1);
    expect(await prisma.broadcastRecipient.count()).toBe(1);

    const restoredContrib = await prisma.contributor.findUniqueOrThrow({
      where: { id: 'contrib-guest-1' },
    });
    expect(restoredContrib.invitationCodeId).toBe('guest-001');
    expect(restoredContrib.thankYouNote).toBe(
      'Thank you so much for celebrating with us!',
    );
    expect(restoredContrib.coverFee).toBe(true);

    // 3. Seed live provider secrets and verify re-import preserves them when backup omits secrets
    await prisma.appConfig.update({
      where: { id: 'global' },
      data: {
        smtpPass: 'preserved-live-smtp-pass',
        resendApiKey: 'preserved-live-resend-key',
        sendgridApiKey: 'preserved-live-sendgrid-key',
        twilioAuthToken: 'preserved-live-twilio-token',
      },
    });

    const preserveImportRes = await importBackup(
      new NextRequest('http://localhost/api/admin/maintenance/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(exportedJson),
      }),
    );
    expect(preserveImportRes.status).toBe(200);

    const restoredCfg = await prisma.appConfig.findUniqueOrThrow({
      where: { id: 'global' },
    });
    expect(restoredCfg.smtpPass).toBe('preserved-live-smtp-pass');
    expect(restoredCfg.resendApiKey).toBe('preserved-live-resend-key');
    expect(restoredCfg.sendgridApiKey).toBe('preserved-live-sendgrid-key');
    expect(restoredCfg.twilioAuthToken).toBe('preserved-live-twilio-token');
    expect(restoredCfg.smtpHost).toBe('smtp.example.com');
    expect(restoredCfg.layoutContainerMaxWidth).toBe('72rem');
    expect(restoredCfg.modules).toEqual({
      ...DEFAULT_MODULE_CONFIG,
      weather: false,
      gallery: false,
    });

    // Wait briefly for background Admin/BulkImport snapshots to settle before cleanup
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

  it('imports legacy 1.0 backup into PostgreSQL by stripping virtual fields and clearing orphaned invitationCodeId links', async () => {
    const legacyV1Backup = {
      version: '1.0',
      schemaVersion: '1.0',
      exportedAt: '2026-05-01T12:00:00.000Z',
      appConfig: [
        {
          id: 'global',
          partner1Name: 'Casey',
          partner2Name: 'Riley',
          multisiteEnabled: false,
          typographyScale: { display: '3rem' },
          spacingScale: { container: '64rem' },
          borderTreatment: { radius: '1rem' },
          brandDimensions: { logoWidth: '120px' },
          fontHeading: 'Playfair Display',
          fontBody: 'Inter',
          fontMono: 'JetBrains Mono',
          modules: { rsvp: true, registry: true },
          createdAt: '2026-05-01T12:00:00.000Z',
          updatedAt: '2026-05-01T12:00:00.000Z',
        },
      ],
      media: [
        {
          id: 'm-legacy',
          url: '/images/gift.jpg',
          createdAt: '2026-05-01T12:00:00.000Z',
          updatedAt: '2026-05-01T12:00:00.000Z',
        },
      ],
      registryItem: [
        {
          id: 'ri-legacy',
          name: 'Espresso Machine',
          description: 'Morning coffee',
          category: 'Kitchen',
          price: 450,
          imageId: 'm-legacy',
          quantity: 1,
          createdAt: '2026-05-01T12:00:00.000Z',
          updatedAt: '2026-05-01T12:00:00.000Z',
        },
      ],
      contributor: [
        {
          id: 'c-legacy',
          name: 'Avery Kim',
          amount: 100,
          registryItemId: 'ri-legacy',
          invitationCodeId: 'deleted-or-unexported-v1-guest',
          createdAt: '2026-05-01T12:00:00.000Z',
          updatedAt: '2026-05-01T12:00:00.000Z',
        },
      ],
    };

    const res = await importBackup(
      new NextRequest('http://localhost/api/admin/maintenance/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(legacyV1Backup),
      }),
    );
    expect(res.status).toBe(200);

    const contrib = await prisma.contributor.findUniqueOrThrow({
      where: { id: 'c-legacy' },
    });
    expect(contrib.invitationCodeId).toBeNull();
    expect(contrib.registryItemId).toBe('ri-legacy');

    await new Promise((resolve) => setTimeout(resolve, 60));
  });

  it('restores historical snapshots in PostgreSQL across AppConfig, Attraction, Contributor, InvitationCode, SeatingTable, and SubEvent without dropping fields', async () => {
    await prisma.appConfig.create({
      data: {
        id: 'global',
        partner1Name: 'Edited Name',
        rsvpGracePeriodHours: 48,
        shippingRecipientName: 'Live Recipient',
        defaultPaymentHandle: '@live-handle',
        smtpHost: 'smtp.live.example.com',
        smtpPass: 'keep-this-smtp-secret',
        twilioAuthToken: 'keep-this-twilio-secret',
      },
    });

    const appSnap = await prisma.snapshotVersion.create({
      data: {
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          partner1Name: 'Original Name',
          partner2Name: 'Taylor',
          brandMonogram: 'O&T',
          brandLogoUrl: '/images/original-logo.svg',
          layoutContainerMaxWidth: '68rem',
        },
      },
    });

    const restoreAppRes = await restoreVersion(
      new NextRequest(
        `http://localhost/api/admin/versions/${appSnap.id}/restore`,
        { method: 'POST' },
      ),
      { params: Promise.resolve({ id: appSnap.id }) },
    );
    expect(restoreAppRes.status).toBe(200);

    const rolledBackConfig = await prisma.appConfig.findUniqueOrThrow({
      where: { id: 'global' },
    });
    expect(rolledBackConfig.partner1Name).toBe('Original Name');
    expect(rolledBackConfig.brandMonogram).toBe('O&T');
    expect(rolledBackConfig.brandLogoUrl).toBe('/images/original-logo.svg');
    expect(rolledBackConfig.layoutContainerMaxWidth).toBe('68rem');
    expect(rolledBackConfig.rsvpGracePeriodHours).toBe(48);
    expect(rolledBackConfig.shippingRecipientName).toBe('Live Recipient');
    expect(rolledBackConfig.defaultPaymentHandle).toBe('@live-handle');
    expect(rolledBackConfig.smtpHost).toBe('smtp.live.example.com');
    expect(rolledBackConfig.smtpPass).toBe('keep-this-smtp-secret');
    expect(rolledBackConfig.twilioAuthToken).toBe('keep-this-twilio-secret');

    const fullAppSnap = await prisma.snapshotVersion.create({
      data: {
        entityType: 'AppConfig',
        entityId: 'global',
        data: {
          partner1Name: 'Restored Partner 1',
          partner2Name: 'Restored Partner 2',
          rsvpOpen: false,
          rsvpDeadlineDate: '2026-10-01',
          rsvpGracePeriodHours: 24,
          rsvpClosedMessage: '<b>Window closed</b>',
          shippingRecipientName: 'Restored Couple',
          shippingAddressLine1: '742 Evergreen Terrace',
          shippingAddressLine2: 'Unit 2',
          shippingCity: 'Springfield',
          shippingState: 'IL',
          shippingZip: '62704',
          shippingCountry: 'USA',
          shippingPhone: '217-555-0100',
          shippingDeliveryNotes: 'Ring bell',
          defaultPaymentHandleType: 'Venmo',
          defaultPaymentHandle: '@restored-couple',
        },
      },
    });
    const fullRestoreRes = await restoreVersion(
      new NextRequest(
        `http://localhost/api/admin/versions/${fullAppSnap.id}/restore`,
        {
          method: 'POST',
        },
      ),
      { params: Promise.resolve({ id: fullAppSnap.id }) },
    );
    expect(fullRestoreRes.status).toBe(200);

    const fullyRestoredConfig = await prisma.appConfig.findUniqueOrThrow({
      where: { id: 'global' },
    });
    expect(fullyRestoredConfig.rsvpOpen).toBe(false);
    expect(fullyRestoredConfig.rsvpDeadlineDate).toBe('2026-10-01');
    expect(fullyRestoredConfig.rsvpGracePeriodHours).toBe(24);
    expect(fullyRestoredConfig.rsvpClosedMessage).toBe('Window closed');
    expect(fullyRestoredConfig.shippingRecipientName).toBe('Restored Couple');
    expect(fullyRestoredConfig.shippingAddressLine1).toBe(
      '742 Evergreen Terrace',
    );
    expect(fullyRestoredConfig.shippingAddressLine2).toBe('Unit 2');
    expect(fullyRestoredConfig.shippingCity).toBe('Springfield');
    expect(fullyRestoredConfig.shippingState).toBe('IL');
    expect(fullyRestoredConfig.shippingZip).toBe('62704');
    expect(fullyRestoredConfig.shippingCountry).toBe('USA');
    expect(fullyRestoredConfig.shippingPhone).toBe('217-555-0100');
    expect(fullyRestoredConfig.shippingDeliveryNotes).toBe('Ring bell');
    expect(fullyRestoredConfig.defaultPaymentHandleType).toBe('Venmo');
    expect(fullyRestoredConfig.defaultPaymentHandle).toBe('@restored-couple');
    expect(fullyRestoredConfig.smtpPass).toBe('keep-this-smtp-secret');
    expect(fullyRestoredConfig.twilioAuthToken).toBe('keep-this-twilio-secret');

    await prisma.media.create({
      data: { id: 'media-contrib-rollback', url: '/images/gift.jpg' },
    });
    await prisma.registryItem.create({
      data: {
        id: 'reg-contrib-rollback',
        name: 'Stand Mixer',
        description: 'Kitchen mixer',
        category: 'Kitchen',
        price: 350,
        imageId: 'media-contrib-rollback',
        quantity: 1,
      },
    });
    const contribSnap = await prisma.snapshotVersion.create({
      data: {
        entityType: 'Contributor',
        entityId: 'contrib-tracking-rollback',
        data: {
          name: 'Casey Rivera',
          email: 'casey@example.com',
          amount: 350,
          refundedAmount: 50,
          status: 'RESERVED',
          date: '2026-07-01T10:00:00.000Z',
          thankYouStatus: 'Sent',
          confirmationEmailSentAt: '2026-07-01T10:01:00.000Z',
          alertEmailSentAt: '2026-07-01T10:01:05.000Z',
          reminderEmailSentAt: '2026-07-02T10:00:00.000Z',
          retailerOrderNumber: 'AMZ-112-999',
          carrier: 'FedEx',
          trackingNumber: '777123456789',
          registryItemId: 'reg-contrib-rollback',
        },
      },
    });
    const contribRestoreRes = await restoreVersion(
      new NextRequest(
        `http://localhost/api/admin/versions/${contribSnap.id}/restore`,
        {
          method: 'POST',
        },
      ),
      { params: Promise.resolve({ id: contribSnap.id }) },
    );
    expect(contribRestoreRes.status).toBe(200);
    const restoredContrib = await prisma.contributor.findUniqueOrThrow({
      where: { id: 'contrib-tracking-rollback' },
    });
    expect(restoredContrib.refundedAmount).toBe(50);
    expect(restoredContrib.status).toBe('RESERVED');
    expect(restoredContrib.confirmationEmailSentAt?.toISOString()).toBe(
      '2026-07-01T10:01:00.000Z',
    );
    expect(restoredContrib.alertEmailSentAt?.toISOString()).toBe(
      '2026-07-01T10:01:05.000Z',
    );
    expect(restoredContrib.reminderEmailSentAt?.toISOString()).toBe(
      '2026-07-02T10:00:00.000Z',
    );
    expect(restoredContrib.retailerOrderNumber).toBe('AMZ-112-999');
    expect(restoredContrib.carrier).toBe('FedEx');
    expect(restoredContrib.trackingNumber).toBe('777123456789');

    const tableSnap = await prisma.snapshotVersion.create({
      data: {
        entityType: 'SeatingTable',
        entityId: 'st-rollback',
        data: {
          name: 'Sweetheart Table',
          shape: 'round',
          capacity: 2,
          x: 40,
          y: 80,
        },
      },
    });
    const tableRes = await restoreVersion(
      new NextRequest(
        `http://localhost/api/admin/versions/${tableSnap.id}/restore`,
        { method: 'POST' },
      ),
      { params: Promise.resolve({ id: tableSnap.id }) },
    );
    expect(tableRes.status).toBe(200);

    const inviteSnap = await prisma.snapshotVersion.create({
      data: {
        entityType: 'InvitationCode',
        entityId: 'inv-rollback',
        data: {
          code: 'ROLLBACK1',
          guestName: 'Robin Patel',
          dietaryNotes: 'Vegan',
          tableId: 'st-rollback',
          seatNumber: 1,
        },
      },
    });
    const inviteRes = await restoreVersion(
      new NextRequest(
        `http://localhost/api/admin/versions/${inviteSnap.id}/restore`,
        { method: 'POST' },
      ),
      { params: Promise.resolve({ id: inviteSnap.id }) },
    );
    expect(inviteRes.status).toBe(200);
    const restoredInvite = await prisma.invitationCode.findUniqueOrThrow({
      where: { id: 'inv-rollback' },
    });
    expect(restoredInvite.dietaryNotes).toBe('Vegan');
    expect(restoredInvite.tableId).toBe('st-rollback');
    expect(restoredInvite.seatNumber).toBe(1);
  });

  it('exports and imports a v2.0 backup where all 10 SQL-nullable outbound messaging columns are null', async () => {
    await prisma.appConfig.create({
      data: {
        id: 'global',
        partner1Name: 'Null',
        partner2Name: 'Delivery',
        baseUrl: 'https://wedding.example.com',
        smtpHost: null,
        smtpPort: null,
        smtpUser: null,
        smtpFrom: null,
        smtpSecure: null,
        resendFrom: null,
        sendgridFrom: null,
        smsProvider: null,
        twilioAccountSid: null,
        twilioFromNumber: null,
        smtpPass: 'preserved-smtp-secret',
      },
    });

    const exportRes = await exportBackup(
      new NextRequest('http://localhost/api/admin/maintenance/export', {
        method: 'GET',
      }),
      {},
    );
    expect(exportRes.status).toBe(200);
    const exportedJson = await readStreamResponseJson(exportRes);
    expect(exportedJson.appConfig[0].smtpHost).toBeNull();
    expect(exportedJson.appConfig[0].smtpPort).toBeNull();
    expect(exportedJson.appConfig[0].smtpSecure).toBeNull();
    expect(exportedJson.appConfig[0].twilioAccountSid).toBeNull();

    const importRes = await importBackup(
      new NextRequest('http://localhost/api/admin/maintenance/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(exportedJson),
      }),
      {},
    );
    expect(importRes.status).toBe(200);

    const importedConfig = await prisma.appConfig.findUniqueOrThrow({
      where: { id: 'global' },
    });
    expect(importedConfig.smtpHost).toBeNull();
    expect(importedConfig.smtpPort).toBeNull();
    expect(importedConfig.smtpUser).toBeNull();
    expect(importedConfig.smtpFrom).toBeNull();
    expect(importedConfig.smtpSecure).toBeNull();
    expect(importedConfig.resendFrom).toBeNull();
    expect(importedConfig.sendgridFrom).toBeNull();
    expect(importedConfig.smsProvider).toBeNull();
    expect(importedConfig.twilioAccountSid).toBeNull();
    expect(importedConfig.twilioFromNumber).toBeNull();
    expect(importedConfig.smtpPass).toBe('preserved-smtp-secret');
  });

  it('restores a 300-household v2.0 backup (11,620 records) in <= 8 transactional SQL round-trips with HTTP 200 under simulated cloud latency', async () => {
    const baseIso = '2026-09-19T16:00:00.000Z';

    // Build a 300-household v2.0 archive totaling 11,620 records across all 18 domain models
    const appConfig = [
      {
        id: 'global',
        partner1Name: 'Alex',
        partner2Name: 'Taylor',
        baseUrl: 'https://wedding.example.com',
        createdAt: baseIso,
        updatedAt: baseIso,
      },
    ]; // 1
    const media = Array.from({ length: 19 }, (_, i) => ({
      id: `bench-media-${i}`,
      url: `/images/bench-${i}.jpg`,
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 19
    const contentNode = Array.from({ length: 40 }, (_, i) => ({
      id: `bench-cn-${i}`,
      type: 'FAQ',
      tags: ['FAQ'],
      data: { question: `Q${i}`, answer: `A${i}` },
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 40
    const seatingTable = Array.from({ length: 30 }, (_, i) => ({
      id: `bench-table-${i}`,
      name: `Table ${i + 1}`,
      capacity: 10,
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 30
    const weddingPartyMember = Array.from({ length: 10 }, (_, i) => ({
      id: `bench-wp-${i}`,
      name: `Party Member ${i}`,
      role: 'Attendant',
      bio: 'Bio',
      side: i % 2 === 0 ? 'BRIDE' : 'GROOM',
      photoId: `bench-media-${i % 19}`,
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 10
    const attraction = Array.from({ length: 10 }, (_, i) => ({
      id: `bench-attr-${i}`,
      name: `Attraction ${i}`,
      description: 'Desc',
      imageId: `bench-media-${i % 19}`,
      category: 'Hotel',
      website: 'https://example.com',
      directions: 'Directions',
      latitude: 41.88,
      longitude: -87.63,
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 10
    const registryItem = Array.from({ length: 40 }, (_, i) => ({
      id: `bench-ri-${i}`,
      name: `Gift ${i}`,
      description: 'Gift desc',
      category: 'Home',
      price: 100,
      imageId: `bench-media-${i % 19}`,
      quantity: 2,
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 40
    const externalRegistry = Array.from({ length: 5 }, (_, i) => ({
      id: `bench-er-${i}`,
      name: `Store ${i}`,
      provider: 'custom',
      url: `https://store${i}.example.com`,
      displayOrder: i,
      isVisible: true,
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 5
    const subEvent = Array.from({ length: 3 }, (_, i) => ({
      id: `bench-se-${i}`,
      title: `Event ${i}`,
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 3
    const broadcastMessage = Array.from({ length: 2 }, (_, i) => ({
      id: `bench-bm-${i}`,
      channel: 'EMAIL',
      subject: `Update ${i}`,
      body: 'Body text',
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 2
    const invitationCode = Array.from({ length: 300 }, (_, i) => ({
      id: `bench-inv-${i}`,
      code: `BENCH-${String(i).padStart(4, '0')}`,
      guestName: `Household ${i}`,
      email: `hh${i}@example.com`,
      partyTags: ['guest'],
      tableId: `bench-table-${i % 30}`,
      seatNumber: (i % 10) + 1,
      plusOneSeatNumbers: [],
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 300
    const householdMember = Array.from({ length: 600 }, (_, i) => ({
      id: `bench-hm-${i}`,
      invitationCodeId: `bench-inv-${Math.floor(i / 2)}`,
      fullName: `Member ${i}`,
      role: i % 2 === 0 ? 'PRIMARY' : 'PARTNER',
      displayOrder: i % 2,
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 600
    const contributor = Array.from({ length: 300 }, (_, i) => ({
      id: `bench-contrib-${i}`,
      name: `Contributor ${i}`,
      amount: 50,
      registryItemId: `bench-ri-${i % 40}`,
      invitationCodeId: `bench-inv-${i}`,
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 300
    const subEventAccess = Array.from({ length: 900 }, (_, i) => ({
      id: `bench-sea-${i}`,
      subEventId: `bench-se-${i % 3}`,
      invitationCodeId: `bench-inv-${Math.floor(i / 3)}`,
      createdAt: baseIso,
    })); // 900
    const subEventRsvp = Array.from({ length: 900 }, (_, i) => ({
      id: `bench-rsvp-${i}`,
      subEventId: `bench-se-${i % 3}`,
      invitationCodeId: `bench-inv-${Math.floor(i / 3)}`,
      status: 'attending',
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 900
    const broadcastRecipient = Array.from({ length: 600 }, (_, i) => ({
      id: `bench-br-${i}`,
      broadcastId: `bench-bm-${i % 2}`,
      invitationCodeId: `bench-inv-${Math.floor(i / 2)}`,
      guestName: `Guest ${i}`,
      destination: `hh${Math.floor(i / 2)}@example.com`,
      createdAt: baseIso,
      updatedAt: baseIso,
    })); // 600
    const subEventMemberRsvp = Array.from({ length: 1800 }, (_, i) => {
      const rsvpIdx = Math.floor(i / 2);
      const hhIdx = Math.floor(rsvpIdx / 3);
      return {
        id: `bench-mr-${i}`,
        subEventRsvpId: `bench-rsvp-${rsvpIdx}`,
        householdMemberId: `bench-hm-${hhIdx * 2 + (i % 2)}`,
        status: 'attending',
        createdAt: baseIso,
        updatedAt: baseIso,
      };
    }); // 1800

    // 460 snapshots covering all 460 snapshotted entities + 5,600 extra snapshots = 6,060 snapshots -> total 11,620 records
    const snapshottedEntities: Array<{ entityType: string; entityId: string }> = [
      { entityType: 'AppConfig', entityId: 'global' },
      ...contentNode.map((x) => ({ entityType: 'ContentNode', entityId: x.id })),
      ...weddingPartyMember.map((x) => ({ entityType: 'WeddingPartyMember', entityId: x.id })),
      ...attraction.map((x) => ({ entityType: 'Attraction', entityId: x.id })),
      ...registryItem.map((x) => ({ entityType: 'RegistryItem', entityId: x.id })),
      ...externalRegistry.map((x) => ({ entityType: 'ExternalRegistry', entityId: x.id })),
      ...seatingTable.map((x) => ({ entityType: 'SeatingTable', entityId: x.id })),
      ...invitationCode.map((x) => ({ entityType: 'InvitationCode', entityId: x.id })),
      ...subEvent.map((x) => ({ entityType: 'SubEvent', entityId: x.id })),
      ...broadcastMessage.map((x) => ({ entityType: 'BroadcastMessage', entityId: x.id })),
    ]; // 460 entities

    const snapshotVersion = [
      ...snapshottedEntities.map((ent, idx) => ({
        id: `bench-snap-base-${idx}`,
        entityType: ent.entityType,
        entityId: ent.entityId,
        data: { id: ent.entityId },
        author: 'Admin',
        createdAt: new Date(Date.UTC(2026, 8, 1, 0, 0, idx)).toISOString(),
      })),
      ...Array.from({ length: 5619 }, (_, idx) => {
        const ent = snapshottedEntities[idx % 200];
        return {
          id: `bench-snap-hist-${idx}`,
          entityType: ent.entityType,
          entityId: ent.entityId,
          data: { id: ent.entityId, rev: idx },
          author: 'Admin',
          createdAt: new Date(Date.UTC(2026, 7, 1, 0, 0, idx)).toISOString(),
        };
      }),
    ]; // 6,079

    const totalRecords =
      appConfig.length +
      media.length +
      contentNode.length +
      seatingTable.length +
      weddingPartyMember.length +
      attraction.length +
      registryItem.length +
      externalRegistry.length +
      subEvent.length +
      broadcastMessage.length +
      invitationCode.length +
      householdMember.length +
      contributor.length +
      subEventAccess.length +
      subEventRsvp.length +
      broadcastRecipient.length +
      subEventMemberRsvp.length +
      snapshotVersion.length;
    expect(totalRecords).toBe(11_620);

    // Instrument pg.Pool.connect to count transactional SQL round-trips and inject 20 ms cloud RTT
    const pool = getPgPool()!;
    const originalConnect = pool.connect.bind(pool);
    let txStatementCount = 0;
    const insertParamCounts: number[] = [];

    (pool as unknown as { connect: typeof pool.connect }).connect = (async (
      ...args: unknown[]
    ) => {
      const client = await (originalConnect as (..._a: unknown[]) => Promise<{
        query: (..._q: unknown[]) => Promise<unknown>;
      }>)(...args);
      const origClientQuery = client.query.bind(client);
      client.query = (async (...qArgs: unknown[]) => {
        const first = qArgs[0];
        const text =
          typeof first === 'string'
            ? first
            : typeof (first as { text?: unknown })?.text === 'string'
              ? ((first as { text: string }).text)
              : '';
        const values =
          typeof first === 'object' && first !== null && Array.isArray((first as { values?: unknown[] }).values)
            ? (first as { values: unknown[] }).values
            : Array.isArray(qArgs[1])
              ? (qArgs[1] as unknown[])
              : [];

        const trimmed = text.trim().toUpperCase();
        if (
          trimmed &&
          !trimmed.startsWith('BEGIN') &&
          !trimmed.startsWith('COMMIT') &&
          !trimmed.startsWith('ROLLBACK')
        ) {
          txStatementCount += 1;
          if (trimmed.includes('JSONB_TO_RECORDSET')) {
            insertParamCounts.push(values.length);
          }
          // Simulate 20 ms cloud network round-trip latency per statement
          await new Promise((r) => setTimeout(r, 20));
        }
        return origClientQuery(...qArgs);
      }) as typeof client.query;
      return client;
    }) as typeof pool.connect;

    try {
      const res = await importBackup(
        new NextRequest('http://localhost/api/admin/maintenance/import', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            version: '2.0',
            schemaVersion: '2.0',
            appConfig,
            media,
            contentNode,
            seatingTable,
            weddingPartyMember,
            attraction,
            registryItem,
            externalRegistry,
            subEvent,
            broadcastMessage,
            invitationCode,
            householdMember,
            contributor,
            subEventAccess,
            subEventRsvp,
            broadcastRecipient,
            subEventMemberRsvp,
            snapshotVersion,
          }),
        }),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true });
      // 1 SET LOCAL + 1 appConfig.findMany + 1 TRUNCATE + 4 tiered INSERTs = 7 (<= 8)
      expect(txStatementCount).toBeLessThanOrEqual(8);
      // 4 tiered queries covering all 18 non-empty tables with 1 JSONB param per table
      expect(insertParamCounts).toEqual([8, 4, 5, 1]);
    } finally {
      (pool as unknown as { connect: typeof pool.connect }).connect = originalConnect;
    }

    expect(await prisma.invitationCode.count()).toBe(300);
    expect(await prisma.householdMember.count()).toBe(600);
    expect(await prisma.subEventMemberRsvp.count()).toBe(1800);
    expect(await prisma.snapshotVersion.count()).toBe(6060);
  });

  it('imports a 460-snapshot v2.0 backup with zero duplicate snapshots, wipes pre-existing snapshots, and preserves AuthLockout and live secrets', async () => {
    const baseIso = '2026-09-19T16:00:00.000Z';

    // Pre-populate target DB with live secrets, a stale snapshot, and an AuthLockout row
    await prisma.appConfig.create({
      data: {
        id: 'global',
        partner1Name: 'Old',
        partner2Name: 'Config',
        smtpPass: 'keep-me-smtp',
        twilioAuthToken: 'keep-me-twilio',
      },
    });
    await prisma.snapshotVersion.create({
      data: {
        id: 'stale-preexisting-snap',
        entityType: 'AppConfig',
        entityId: 'global',
        data: { stale: true },
        author: 'Admin',
      },
    });
    await prisma.authLockout.create({
      data: {
        keyHash: 'lockout-preserve-hash',
        count: 5,
        resetAt: new Date('2026-12-31T00:00:00.000Z'),
      },
    });

    try {
      const invitationCode = Array.from({ length: 459 }, (_, i) => ({
        id: `dedup-inv-${i}`,
        code: `DEDUP-${i}`,
        guestName: `Guest ${i}`,
        createdAt: baseIso,
        updatedAt: baseIso,
      }));
      const snapshotVersion = [
        {
          id: 'dedup-snap-app',
          entityType: 'AppConfig',
          entityId: 'global',
          data: { id: 'global', partner1Name: 'Restored' },
          author: 'Admin',
          createdAt: baseIso,
        },
        ...invitationCode.map((inv, idx) => ({
          id: `dedup-snap-inv-${idx}`,
          entityType: 'InvitationCode',
          entityId: inv.id,
          data: { id: inv.id, code: inv.code },
          author: 'Admin',
          createdAt: baseIso,
        })),
      ];
      expect(snapshotVersion).toHaveLength(460);

      const res = await importBackup(
        new NextRequest('http://localhost/api/admin/maintenance/import', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            version: '2.0',
            schemaVersion: '2.0',
            appConfig: [
              {
                id: 'global',
                partner1Name: 'Restored',
                partner2Name: 'Couple',
                createdAt: baseIso,
                updatedAt: baseIso,
              },
            ],
            registryItem: [],
            invitationCode,
            snapshotVersion,
          }),
        }),
      );
      expect(res.status).toBe(200);

      // Exactly 460 snapshots (no Admin/BulkImport duplicates, no stale pre-existing snapshot)
      expect(await prisma.snapshotVersion.count()).toBe(460);
      expect(
        await prisma.snapshotVersion.findUnique({ where: { id: 'stale-preexisting-snap' } }),
      ).toBeNull();
      expect(
        await prisma.snapshotVersion.count({ where: { author: 'Admin/BulkImport' } }),
      ).toBe(0);

      // AuthLockout row preserved untouched
      const lockout = await prisma.authLockout.findUnique({
        where: { keyHash: 'lockout-preserve-hash' },
      });
      expect(lockout?.count).toBe(5);

      // Live AppConfig secrets preserved
      const cfg = await prisma.appConfig.findUniqueOrThrow({ where: { id: 'global' } });
      expect(cfg.smtpPass).toBe('keep-me-smtp');
      expect(cfg.twilioAuthToken).toBe('keep-me-twilio');
    } finally {
      await prisma.authLockout.deleteMany({
        where: { keyHash: 'lockout-preserve-hash' },
      });
    }
  });

  it('imports a 2,500-snapshot v2.0 backup with 10 entities at 50 versions without evicting any oldest revision and clears pre-existing snapshots', async () => {
    const baseIso = '2026-09-19T16:00:00.000Z';

    // Pre-existing snapshot in target DB that must be wiped
    await prisma.snapshotVersion.create({
      data: {
        id: 'preexisting-target-snap',
        entityType: 'ContentNode',
        entityId: 'cn-0',
        data: { stale: true },
        author: 'Admin',
      },
    });

    const contentNode = Array.from({ length: 10 }, (_, i) => ({
      id: `cn-${i}`,
      type: 'FAQ',
      tags: ['FAQ'],
      data: { question: `Q${i}`, answer: `A${i}` },
      createdAt: baseIso,
      updatedAt: baseIso,
    }));

    // 10 entities × 50 versions = 500 snapshots + 2,000 additional snapshots across 40 other entities = 2,500 snapshots
    const extraNodes = Array.from({ length: 40 }, (_, i) => ({
      id: `cn-extra-${i}`,
      type: 'FAQ',
      tags: ['FAQ'],
      data: { question: `EQ${i}`, answer: `EA${i}` },
      createdAt: baseIso,
      updatedAt: baseIso,
    }));
    const allNodes = [...contentNode, ...extraNodes];

    const snapshotVersion: Array<{
      id: string;
      entityType: string;
      entityId: string;
      data: Record<string, unknown>;
      author: string;
      createdAt: string;
    }> = [];

    for (const node of allNodes) {
      for (let v = 0; v < 50; v++) {
        snapshotVersion.push({
          id: `snap-${node.id}-v${String(v).padStart(2, '0')}`,
          entityType: 'ContentNode',
          entityId: node.id,
          data: { id: node.id, version: v },
          author: 'Admin',
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, v)).toISOString(),
        });
      }
    }
    expect(snapshotVersion).toHaveLength(2500);

    // Also include 1 snapshot for AppConfig so total is exact if we check the 10 entities' oldest revisions
    const res = await importBackup(
      new NextRequest('http://localhost/api/admin/maintenance/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          version: '2.0',
          schemaVersion: '2.0',
          appConfig: [
            {
              id: 'global',
              partner1Name: 'Alex',
              partner2Name: 'Taylor',
              createdAt: baseIso,
              updatedAt: baseIso,
            },
          ],
          contentNode: allNodes,
          registryItem: [],
          snapshotVersion,
        }),
      }),
    );
    expect(res.status).toBe(200);

    // Pre-existing snapshot is gone
    expect(
      await prisma.snapshotVersion.findUnique({ where: { id: 'preexisting-target-snap' } }),
    ).toBeNull();

    // All 10 oldest revisions (v00) are retained (zero evicted!)
    const oldestIds = contentNode.map((n) => `snap-${n.id}-v00`);
    const retainedOldest = await prisma.snapshotVersion.findMany({
      where: { id: { in: oldestIds } },
    });
    expect(retainedOldest).toHaveLength(10);

    // Each of the 10 entities has exactly 50 snapshots (no Admin/BulkImport duplicate)
    for (const node of contentNode) {
      expect(
        await prisma.snapshotVersion.count({
          where: { entityType: 'ContentNode', entityId: node.id },
        }),
      ).toBe(50);
    }
  });

  it('imports a v1.0 backup without snapshotVersion by creating one sanitized Admin/BulkImport snapshot per imported record across the 10 snapshotted models', async () => {
    const baseIso = '2026-09-19T16:00:00.000Z';

    await prisma.appConfig.create({
      data: {
        id: 'global',
        partner1Name: 'Live',
        partner2Name: 'Secrets',
        smtpPass: 'live-secret-smtp',
        resendApiKey: 'live-secret-resend',
      },
    });

    const v1Payload = {
      version: '1.0',
      schemaVersion: '1.0',
      appConfig: [
        {
          id: 'global',
          partner1Name: 'Legacy1',
          partner2Name: 'Legacy2',
          createdAt: baseIso,
          updatedAt: baseIso,
        },
      ],
      media: [{ id: 'v1-m1', url: '/images/v1.jpg', createdAt: baseIso, updatedAt: baseIso }],
      contentNode: [
        {
          id: 'v1-cn1',
          type: 'FAQ',
          tags: ['FAQ'],
          data: { question: 'Q', answer: 'A' },
          createdAt: baseIso,
          updatedAt: baseIso,
        },
      ],
      weddingPartyMember: [
        {
          id: 'v1-wp1',
          name: 'Sam',
          role: 'Officiant',
          bio: 'Bio',
          photoId: 'v1-m1',
          createdAt: baseIso,
          updatedAt: baseIso,
        },
      ],
      attraction: [
        {
          id: 'v1-att1',
          name: 'Hotel',
          description: 'Desc',
          imageId: 'v1-m1',
          category: 'Hotel',
          website: 'https://hotel.example.com',
          directions: 'North',
          latitude: 41.88,
          longitude: -87.63,
          createdAt: baseIso,
          updatedAt: baseIso,
        },
      ],
      registryItem: [
        {
          id: 'v1-ri1',
          name: 'Kettle',
          description: 'Tea kettle',
          category: 'Kitchen',
          price: 80,
          imageId: 'v1-m1',
          quantity: 1,
          createdAt: baseIso,
          updatedAt: baseIso,
        },
      ],
      externalRegistry: [
        {
          id: 'v1-er1',
          name: 'Crate',
          provider: 'custom',
          url: 'https://crate.example.com',
          createdAt: baseIso,
          updatedAt: baseIso,
        },
      ],
      seatingTable: [
        {
          id: 'v1-st1',
          name: 'Table 1',
          createdAt: baseIso,
          updatedAt: baseIso,
        },
      ],
      invitationCode: [
        {
          id: 'v1-inv1',
          code: 'V1CODE',
          guestName: 'Guest V1',
          tableId: 'v1-st1',
          extraFields: {
            shuttle: true,
            rsvpDraft: { step: 1, draftOnly: true },
          },
          createdAt: baseIso,
          updatedAt: baseIso,
        },
      ],
      subEvent: [
        {
          id: 'v1-se1',
          title: 'Ceremony',
          createdAt: baseIso,
          updatedAt: baseIso,
        },
      ],
      broadcastMessage: [
        {
          id: 'v1-bm1',
          channel: 'EMAIL',
          body: 'Hello',
          createdAt: baseIso,
          updatedAt: baseIso,
        },
      ],
    };

    const res = await importBackup(
      new NextRequest('http://localhost/api/admin/maintenance/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(v1Payload),
      }),
    );
    expect(res.status).toBe(200);

    // 10 snapshotted models × 1 record each = 10 Admin/BulkImport snapshots
    const snapshots = await prisma.snapshotVersion.findMany();
    expect(snapshots).toHaveLength(10);
    expect(snapshots.every((s) => s.author === 'Admin/BulkImport')).toBe(true);

    // AppConfig snapshot has zero secrets, while live AppConfig row preserved them
    const appSnap = snapshots.find((s) => s.entityType === 'AppConfig');
    expect((appSnap?.data as Record<string, unknown>).smtpPass).toBeUndefined();
    expect((appSnap?.data as Record<string, unknown>).resendApiKey).toBeUndefined();
    const liveCfg = await prisma.appConfig.findUniqueOrThrow({ where: { id: 'global' } });
    expect(liveCfg.smtpPass).toBe('live-secret-smtp');
    expect(liveCfg.resendApiKey).toBe('live-secret-resend');

    // InvitationCode snapshot stripped rsvpDraft while keeping shuttle
    const invSnap = snapshots.find((s) => s.entityType === 'InvitationCode');
    const invSnapExtra = (invSnap?.data as { extraFields?: Record<string, unknown> })?.extraFields;
    expect(invSnapExtra?.shuttle).toBe(true);
    expect(invSnapExtra?.rsvpDraft).toBeUndefined();
  });

  it('rolls back atomically on foreign-key violation and leaves pre-existing rows intact', async () => {
    const baseIso = '2026-09-19T16:00:00.000Z';
    await prisma.appConfig.create({
      data: {
        id: 'global',
        partner1Name: 'BeforeRollback',
        partner2Name: 'Intact',
      },
    });
    await prisma.snapshotVersion.create({
      data: {
        id: 'before-rollback-snap',
        entityType: 'AppConfig',
        entityId: 'global',
        data: { partner1Name: 'BeforeRollback' },
        author: 'Admin',
      },
    });

    // RegistryItem references a non-existent Media ID -> Tier 2 FK violation triggers rollback
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await importBackup(
        new NextRequest('http://localhost/api/admin/maintenance/import', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            version: '2.0',
            schemaVersion: '2.0',
            appConfig: [
              {
                id: 'global',
                partner1Name: 'ShouldRollback',
                partner2Name: 'Nope',
                createdAt: baseIso,
                updatedAt: baseIso,
              },
            ],
            media: [],
            registryItem: [
              {
                id: 'bad-ri',
                name: 'Broken Gift',
                description: 'Missing media FK',
                category: 'Kitchen',
                price: 50,
                imageId: 'missing-media-id',
                quantity: 1,
                createdAt: baseIso,
                updatedAt: baseIso,
              },
            ],
          }),
        }),
      );
      expect(res.status).toBe(500);
    } finally {
      consoleErrorSpy.mockRestore();
    }

    // Pre-existing AppConfig and SnapshotVersion remain completely intact
    const cfg = await prisma.appConfig.findUniqueOrThrow({ where: { id: 'global' } });
    expect(cfg.partner1Name).toBe('BeforeRollback');
    expect(
      await prisma.snapshotVersion.findUnique({ where: { id: 'before-rollback-snap' } }),
    ).not.toBeNull();
  });

  it('executes schema-qualified TRUNCATE and tiered jsonb_to_recordset inserts against a custom PostgreSQL schema', async () => {
    const customSchema = 'backup_custom_schema';
    const customUrl = `postgresql://wedding:wedding123@localhost:5432/wedding_test?schema=${customSchema}&sslmode=disable`;
    const baseIso = '2026-09-19T16:00:00.000Z';

    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${customSchema}" CASCADE`);
    await prisma.$executeRawUnsafe(`CREATE SCHEMA "${customSchema}"`);
    try {
      // Clone all 18 table structures + enum into custom schema
      await prisma.$executeRawUnsafe(
        `CREATE TYPE "${customSchema}"."WeddingPartySide" AS ENUM ('BRIDE', 'GROOM', 'JOINT')`,
      );
      const tables = [
        'AppConfig',
        'ContentNode',
        'Media',
        'SeatingTable',
        'ExternalRegistry',
        'SubEvent',
        'BroadcastMessage',
        'SnapshotVersion',
        'InvitationCode',
        'Attraction',
        'RegistryItem',
        'HouseholdMember',
        'Contributor',
        'SubEventAccess',
        'SubEventRsvp',
        'BroadcastRecipient',
        'SubEventMemberRsvp',
      ];
      for (const tbl of tables) {
        await prisma.$executeRawUnsafe(
          `CREATE TABLE "${customSchema}"."${tbl}" (LIKE "public"."${tbl}" INCLUDING ALL)`,
        );
      }
      await prisma.$executeRawUnsafe(
        `CREATE TABLE "${customSchema}"."WeddingPartyMember" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "name" TEXT NOT NULL,
          "role" TEXT NOT NULL,
          "bio" TEXT NOT NULL,
          "side" "${customSchema}"."WeddingPartySide",
          "photoId" TEXT,
          "link" TEXT,
          "order" INTEGER NOT NULL DEFAULT 0,
          "isSample" BOOLEAN NOT NULL DEFAULT false,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL
        )`,
      );

      const truncateSql = buildBackupTruncateSql(customUrl);
      await prisma.$executeRawUnsafe(truncateSql);

      const plans = buildTieredBackupInsertQueries(
        {
          media: [{ id: 'cs-m1', url: '/images/cs.jpg', createdAt: baseIso, updatedAt: baseIso }],
          weddingPartyMember: [
            {
              id: 'cs-wp1',
              name: 'Jordan',
              role: 'Best Person',
              bio: 'Bio',
              side: 'JOINT',
              photoId: 'cs-m1',
              createdAt: baseIso,
              updatedAt: baseIso,
            },
          ],
        },
        customUrl,
      );
      for (const plan of plans) {
        let sql = plan.segments[0];
        for (let i = 0; i < plan.params.length; i++) {
          sql += `$${i + 1}${plan.segments[i + 1]}`;
        }
        await prisma.$executeRawUnsafe(sql, ...plan.params);
      }

      const rows = await prisma.$queryRawUnsafe<Array<{ id: string; side: string }>>(
        `SELECT "id", "side"::text AS "side" FROM "${customSchema}"."WeddingPartyMember"`,
      );
      expect(rows).toEqual([{ id: 'cs-wp1', side: 'JOINT' }]);
    } finally {
      await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${customSchema}" CASCADE`);
    }
  });
});
