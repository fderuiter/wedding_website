/**
 * @jest-environment node
 */

import { createRegistryRepository } from '../repository';
import { RegistryItemAdminService } from '../admin.service';
import { translateContributorSnapshot, translateSnapshotToActive } from '../schemas';
import { dispatchContributionNotifications } from '../notifications';
import { MultiChannelMessagingProvider } from '@/features/broadcast';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';

// Unmock @prisma/client for this test file so we can interact with the real PostgreSQL container
jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');

const { PrismaClient } = jest.requireActual('@prisma/client');

const connectionString = process.env.DATABASE_URL || 'postgresql://wedding:wedding123@localhost:5432/wedding_test?schema=public';

const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const realPrisma = new PrismaClient({ adapter });

// Instantiate RegistryRepository with the real PrismaClient using test factory
const realRepository = createRegistryRepository(realPrisma);

describe('Registry Gift Contribution Concurrency & Row-Level Locking', () => {
  let testItem: any;

  beforeAll(async () => {
    // Check database schema readiness and verify migration state
    try {
      await realPrisma.registryItem.findFirst();
    } catch {
      const { execSync } = await import('node:child_process');
      execSync('npx prisma db push', { stdio: 'pipe' });
    }
  });

  beforeEach(async () => {
    // Clean up registry items and media before each test
    await realPrisma.snapshotVersion.deleteMany();
    await realPrisma.contributor.deleteMany();
    await realPrisma.registryItem.deleteMany();
    await realPrisma.media.deleteMany();

    // Create a media item for the imageId foreign key requirement
    const media = await realPrisma.media.create({
      data: {
        url: '/images/placeholder.png',
        altText: 'Placeholder Image',
        isDecorative: true,
      },
    });

    // Create a group gift registry item with a total target price of 100
    testItem = await realPrisma.registryItem.create({
      data: {
        name: 'Sofa Group Gift',
        description: 'A beautiful group gift sofa.',
        category: 'Living Room',
        price: 100,
        imageId: media.id,
        quantity: 1,
        isGroupGift: true,
        amountContributed: 0,
        purchased: false,
      },
    });
  });

  afterAll(async () => {
    // Clean up database after tests complete
    await realPrisma.snapshotVersion.deleteMany();
    await realPrisma.contributor.deleteMany();
    await realPrisma.registryItem.deleteMany();
    await realPrisma.media.deleteMany();
    if (pool) {
      await pool.query('VACUUM ANALYZE "Contributor", "RegistryItem", "SnapshotVersion";');
    }
    await realPrisma.$disconnect();
    if (pool) {
      await pool.end();
    }
  });

  test('prevents overfunding of group gifts on concurrent contributions', async () => {
    // Current amountContributed is 0, price is 100.
    // Let's assume there is only 30 remaining amount. We contribute 70 first.
    await realRepository.contributeToItem(testItem.id, {
      name: 'User A',
      amount: 70,
    });

    // Now remaining amount is 30.
    // Two concurrent users attempt to contribute 30 each at the exact same moment.
    const contributionPromise1 = realRepository.contributeToItem(testItem.id, {
      name: 'User B',
      amount: 30,
    });
    const contributionPromise2 = realRepository.contributeToItem(testItem.id, {
      name: 'User C',
      amount: 30,
    });

    // Run both simultaneously and capture outcomes
    const results = await Promise.allSettled([contributionPromise1, contributionPromise2]);

    const succeeded = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');

    // Exactly one must succeed, and exactly one must fail because price (100) cannot be exceeded.
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);

    // Verify the failure reason is one of the expected validation errors
    const failureReason = (failed[0] as PromiseRejectedResult).reason;
    const allowedErrors = [
      'This item has already been purchased.',
      'Contribution cannot be greater than the remaining amount.'
    ];
    expect(allowedErrors).toContain(failureReason.message);

    // Verify the final amount contributed is exactly 100, and is marked as purchased
    const finalItem = await realPrisma.registryItem.findUnique({
      where: { id: testItem.id },
      include: { contributors: true },
    });

    expect(finalItem).toBeDefined();
    expect(finalItem!.amountContributed).toBe(100);
    expect(finalItem!.purchased).toBe(true);
    expect(finalItem!.contributors).toHaveLength(2); // User A (70) and User B or C (30)
  });

  test('prevents double-purchasing a unique standard gift on concurrent full purchases', async () => {
    // A standard gift (not group gift) with target price of 100.
    // Two users simultaneously attempt to buy it by contributing the full 100.
    const purchasePromise1 = realRepository.contributeToItem(testItem.id, {
      name: 'Buyer 1',
      amount: 100,
    });
    const purchasePromise2 = realRepository.contributeToItem(testItem.id, {
      name: 'Buyer 2',
      amount: 100,
    });

    // Run both simultaneously
    const results = await Promise.allSettled([purchasePromise1, purchasePromise2]);

    const succeeded = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');

    // Exactly one must succeed, and the other must be rejected
    expect(succeeded).toHaveLength(1);
    expect(failed).toHaveLength(1);

    // One of the errors could be 'This item has already been purchased.' or 'Contribution cannot be greater than the remaining amount.'
    const failureReason = (failed[0] as PromiseRejectedResult).reason;
    const allowedErrors = [
      'This item has already been purchased.',
      'Contribution cannot be greater than the remaining amount.'
    ];
    expect(allowedErrors).toContain(failureReason.message);

    // Verify final database state is correct and has exactly 1 contributor
    const finalItem = await realPrisma.registryItem.findUnique({
      where: { id: testItem.id },
      include: { contributors: true },
    });

    expect(finalItem).toBeDefined();
    expect(finalItem!.amountContributed).toBe(100);
    expect(finalItem!.purchased).toBe(true);
    expect(finalItem!.contributors).toHaveLength(1); // Only the winner
  });

  test('claims email send timestamps atomically across concurrent contribute and webhook calls so zero duplicate emails are sent', async () => {
    const sendEmailSpy = jest
      .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
      .mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return { success: true };
      });

    try {
      const sharedContribution = {
        name: 'Concurrent Card Guest',
        email: 'concurrent.guest@example.com',
        amount: 50,
        coverFee: true,
        message: 'Arriving together!',
        stripePaymentIntentId: 'pi_concurrent_atomic_123',
        stripeChargeId: 'ch_concurrent_atomic_123',
        transactionTimestamp: new Date('2026-11-20T12:00:00.000Z'),
      };

      const sharedConfig = {
        emailProvider: 'smtp',
        smtpHost: 'smtp.wedding.test',
        smtpFrom: 'noreply@wedding.test',
        contactEmail: 'couple@wedding.test',
        baseUrl: 'https://couple.wedding.test',
        timezone: 'UTC',
      };

      const simulateEndpoint = async () => {
        const updatedItem = await realRepository.contributeToItem(testItem.id, sharedContribution);
        await dispatchContributionNotifications({
          itemId: testItem.id,
          updatedItem,
          contribution: sharedContribution,
          config: sharedConfig,
          requestUrl: 'https://couple.wedding.test/api/registry/contribute',
          repository: realRepository,
        });
      };

      // Simulate browser callback and Stripe webhook arriving simultaneously
      await Promise.all([simulateEndpoint(), simulateEndpoint()]);

      const contributors = await realPrisma.contributor.findMany({
        where: { stripePaymentIntentId: 'pi_concurrent_atomic_123' },
      });
      expect(contributors).toHaveLength(1);
      expect(contributors[0].confirmationEmailSentAt).toBeInstanceOf(Date);
      expect(contributors[0].alertEmailSentAt).toBeInstanceOf(Date);

      // Exactly 1 guest confirmation email and 1 couple alert email sent across both concurrent executions
      expect(sendEmailSpy).toHaveBeenCalledTimes(2);
      const recipients = sendEmailSpy.mock.calls.map(([payload]) => payload.to).sort();
      expect(recipients).toEqual(['concurrent.guest@example.com', 'couple@wedding.test']);
    } finally {
      sendEmailSpy.mockRestore();
    }
  });

  test('enforces unique stripePaymentIntentId across items while keeping concurrent same-item writes idempotent and allowing multiple null values', async () => {
    const media = await realPrisma.media.findFirstOrThrow();
    const otherItem = await realPrisma.registryItem.create({
      data: {
        name: 'Second Cash Fund',
        description: 'Another fund.',
        category: 'Cash Fund',
        itemType: 'CASH_FUND',
        price: 500,
        imageId: media.id,
        quantity: 1,
        isGroupGift: true,
        amountContributed: 0,
        purchased: false,
      },
    });

    // Concurrent writes for the exact same stripePaymentIntentId and same itemId stay idempotent
    const [res1, res2] = await Promise.all([
      realRepository.contributeToItem(testItem.id, {
        name: 'Card Guest',
        amount: 40,
        coverFee: true,
        stripePaymentIntentId: 'pi_concurrent_same_item_1',
        stripeChargeId: 'ch_concurrent_1',
      }),
      realRepository.contributeToItem(testItem.id, {
        name: 'Card Guest',
        amount: 40,
        coverFee: true,
        stripePaymentIntentId: 'pi_concurrent_same_item_1',
        stripeChargeId: 'ch_concurrent_1',
      }),
    ]);

    expect(res1.amountContributed).toBe(40);
    expect(res2.amountContributed).toBe(40);

    const afterSameItem = await realPrisma.registryItem.findUnique({
      where: { id: testItem.id },
      include: { contributors: true },
    });
    expect(afterSameItem!.contributors).toHaveLength(1);

    // Reusing the same stripePaymentIntentId on a different item must be rejected
    await expect(
      realRepository.contributeToItem(otherItem.id, {
        name: 'Replay Guest',
        amount: 40,
        coverFee: true,
        stripePaymentIntentId: 'pi_concurrent_same_item_1',
      })
    ).rejects.toThrow('Stripe PaymentIntent has already been used for another registry item.');

    // Multiple non-card contributions with null stripePaymentIntentId succeed without unique conflict
    await realRepository.contributeToItem(otherItem.id, {
      name: 'Direct Guest 1',
      amount: 50,
    });
    await realRepository.contributeToItem(otherItem.id, {
      name: 'Direct Guest 2',
      amount: 75,
    });

    const afterNulls = await realPrisma.registryItem.findUnique({
      where: { id: otherItem.id },
      include: { contributors: true },
    });
    expect(afterNulls!.amountContributed).toBe(125);
    expect(afterNulls!.contributors).toHaveLength(2);
  }, 30000);

  test('recalculates purchased transactionally on fund goal/quantity edits and enforces HTTP 409 fractional group-gift guardrails in PostgreSQL', async () => {
    const realAdminService = new RegistryItemAdminService(realPrisma);
    const media = await realPrisma.media.findFirstOrThrow();

    // 1. Funded $500 fund raised to $1,000 reopens for $500 remaining gift without losing contributor
    const fund = await realPrisma.registryItem.create({
      data: {
        name: 'Honeymoon Flights Fund',
        description: 'Round-trip airfare.',
        category: 'Travel',
        itemType: 'CASH_FUND',
        price: 500,
        imageId: media.id,
        quantity: 1,
        isGroupGift: true,
        amountContributed: 0,
        purchased: false,
      },
    });

    const fullyFunded = await realRepository.contributeToItem(fund.id, {
      name: 'First Donor',
      amount: 500,
    });
    expect(fullyFunded.purchased).toBe(true);
    expect(fullyFunded.amountContributed).toBe(500);

    const raisedFund = await realAdminService.update(fund.id, { price: 1000 }, 'Admin');
    expect(raisedFund.price).toBe(1000);
    expect(raisedFund.purchased).toBe(false);
    expect(raisedFund.amountContributed).toBe(500);

    const secondGift = await realRepository.contributeToItem(fund.id, {
      name: 'Second Donor',
      amount: 500,
    });
    expect(secondGift.purchased).toBe(true);
    expect(secondGift.amountContributed).toBe(1000);
    expect(secondGift.contributors).toHaveLength(2);

    // 2. Lowering quantity from 4 to 2 when $130 (2 x $65) is already claimed marks purchased=true immediately
    const towels = await realPrisma.registryItem.create({
      data: {
        name: 'Luxury Bath Towel Set',
        description: 'Plush cotton towels.',
        category: 'Bath',
        itemType: 'PHYSICAL',
        price: 65,
        imageId: media.id,
        quantity: 4,
        isGroupGift: false,
        amountContributed: 0,
        purchased: false,
      },
    });

    const partialTowels = await realRepository.contributeToItem(towels.id, {
      name: 'Sarah Johnson',
      amount: 130,
    });
    expect(partialTowels.purchased).toBe(false);
    expect(partialTowels.amountContributed).toBe(130);

    const loweredQtyTowels = await realRepository.updateItem(towels.id, { quantity: 2 });
    expect(loweredQtyTowels.quantity).toBe(2);
    expect(loweredQtyTowels.amountContributed).toBe(130);
    expect(loweredQtyTowels.purchased).toBe(true);

    // 3. Disabling isGroupGift on a $400 PHYSICAL item with $100 raised throws HTTP 409
    const mixer = await realPrisma.registryItem.create({
      data: {
        name: 'Stand Mixer',
        description: 'Countertop stand mixer.',
        category: 'Kitchen',
        itemType: 'PHYSICAL',
        price: 400,
        imageId: media.id,
        quantity: 1,
        isGroupGift: true,
        amountContributed: 0,
        purchased: false,
      },
    });

    await realRepository.contributeToItem(mixer.id, {
      name: 'Partial Contributor',
      amount: 100,
    });

    await expect(
      realRepository.updateItem(mixer.id, { isGroupGift: false })
    ).rejects.toMatchObject({
      statusCode: 409,
    });

    await expect(
      realAdminService.update(mixer.id, { isGroupGift: false }, 'Admin')
    ).rejects.toMatchObject({
      statusCode: 409,
    });

    const persistedMixer = await realPrisma.registryItem.findUniqueOrThrow({
      where: { id: mixer.id },
    });
    expect(persistedMixer.isGroupGift).toBe(true);
    expect(persistedMixer.amountContributed).toBe(100);
    expect(persistedMixer.purchased).toBe(false);
  }, 30000);

  test('batches 100-item updateBatch edits and 25-contributor unclaimItem resets in O(1) PostgreSQL queries with full snapshot parity', async () => {
    const wireQueries: string[] = [];
    const tracedPool = new Pool({ connectionString });
    const wrapQuery = (target: any) => {
      const origQuery = target.query.bind(target);
      target.query = (...args: any[]) => {
        const first = args[0];
        const sqlText = typeof first === 'string' ? first : first?.text;
        if (typeof sqlText === 'string') {
          wireQueries.push(sqlText.trim());
        }
        return origQuery(...args);
      };
    };
    wrapQuery(tracedPool);
    const origConnect = tracedPool.connect.bind(tracedPool);
    tracedPool.connect = (async (...args: any[]) => {
      const client: any = await (origConnect as any)(...args);
      if (client && !client.__wireWrapped) {
        wrapQuery(client);
        client.__wireWrapped = true;
      }
      return client;
    }) as typeof tracedPool.connect;

    const tracedPrisma = new PrismaClient({ adapter: new PrismaPg(tracedPool) });
    const tracedAdminService = new RegistryItemAdminService(tracedPrisma);
    const tracedRepository = createRegistryRepository(tracedPrisma);

    try {
      const media = await realPrisma.media.findFirstOrThrow();

      // Seed 100 registry items:
      // - Items 0..19: claimed at $100 (1 contributor of $100, purchased = true)
      // - Items 20..29: group gifts with $200 contributed toward $250 (purchased = false)
      // - Items 30..99: unclaimed at $100 (purchased = false)
      const createdItems = await Promise.all(
        Array.from({ length: 100 }, (_, idx) =>
          realPrisma.registryItem.create({
            data: {
              name: `Batch Item ${String(idx + 1).padStart(3, '0')}`,
              description: 'Initial description',
              category: 'Home',
              itemType: 'PHYSICAL',
              price: idx >= 20 && idx < 30 ? 250 : 100,
              quantity: 1,
              imageId: media.id,
              isGroupGift: idx >= 20 && idx < 30,
              isMostWanted: false,
              displayOrder: idx,
              amountContributed: idx < 20 ? 100 : idx < 30 ? 200 : 0,
              purchased: idx < 20,
              purchaserName: idx < 20 ? `Buyer ${idx + 1}` : null,
            },
          })
        )
      );

      await realPrisma.contributor.createMany({
        data: [
          ...createdItems.slice(0, 20).map((item, idx) => ({
            registryItemId: item.id,
            name: `Buyer ${idx + 1}`,
            amount: 100,
            refundedAmount: 0,
            status: 'CONFIRMED',
            thankYouStatus: 'Unsent',
          })),
          ...createdItems.slice(20, 30).map((item, idx) => ({
            registryItemId: item.id,
            name: `Group Donor ${idx + 1}`,
            amount: 200,
            refundedAmount: 0,
            status: 'CONFIRMED',
            thankYouStatus: 'Unsent',
          })),
        ],
      });

      const allIds = createdItems.map((item) => item.id);

      // 1. 100-item metadata-only batch update -> zero FOR UPDATE locks, 1 UPDATE, 1 SnapshotVersion INSERT
      wireQueries.length = 0;
      const metadataUpdated = await tracedAdminService.updateBatch(
        allIds,
        { isMostWanted: true, category: 'Featured' },
        'BatchMetadataAdmin'
      );
      const metadataTxQueries = [...wireQueries];

      expect(metadataUpdated).toHaveLength(100);
      expect(metadataTxQueries.filter((q) => /FOR UPDATE/i.test(q))).toHaveLength(0);
      expect(metadataTxQueries.filter((q) => /^\s*UPDATE\b/i.test(q))).toHaveLength(1);
      expect(metadataTxQueries.length).toBeLessThanOrEqual(6);

      // 2. 100-item financial batch update (price = 200):
      // - Items 0..19 ($100 contributed < $200) reopen (purchased: true -> false)
      // - Items 20..29 ($200 contributed >= $200) complete (purchased: false -> true)
      // - Items 30..99 ($0 contributed) stay purchased = false (unchanged ledger)
      wireQueries.length = 0;
      const priceUpdated = await tracedAdminService.updateBatch(
        allIds,
        { price: 200 },
        'BatchLedgerAdmin'
      );
      const ledgerTxQueries = [...wireQueries];

      expect(priceUpdated).toHaveLength(100);
      expect(ledgerTxQueries.filter((q) => /FOR UPDATE/i.test(q))).toHaveLength(1);
      // Exactly 2 UPDATE statements across all 100 items: 1 updateManyAndReturn + 1 UPDATE ... FROM (VALUES ...)
      expect(ledgerTxQueries.filter((q) => /^\s*UPDATE\b/i.test(q))).toHaveLength(2);
      expect(ledgerTxQueries.length).toBeLessThanOrEqual(10);

      const persistedReopened = await realPrisma.registryItem.findUniqueOrThrow({
        where: { id: createdItems[0].id },
      });
      expect(persistedReopened.price).toBe(200);
      expect(persistedReopened.amountContributed).toBe(100);
      expect(persistedReopened.purchased).toBe(false);
      expect(persistedReopened.purchaserName).toBe('Buyer 1');

      const persistedCompleted = await realPrisma.registryItem.findUniqueOrThrow({
        where: { id: createdItems[20].id },
      });
      expect(persistedCompleted.price).toBe(200);
      expect(persistedCompleted.amountContributed).toBe(200);
      expect(persistedCompleted.purchased).toBe(true);

      const batchSnapshots = await realPrisma.snapshotVersion.findMany({
        where: { entityType: 'RegistryItem', author: 'BatchLedgerAdmin' },
      });
      expect(batchSnapshots).toHaveLength(100);
      const sampleSnapshot = batchSnapshots.find((s: any) => s.entityId === createdItems[20].id);
      expect(translateSnapshotToActive(sampleSnapshot?.data)).toEqual(
        expect.objectContaining({
          price: 200,
          amountContributed: 200,
          purchased: true,
        })
      );

      // 3. HTTP 409 rollback in updateBatch when fractional contribution blocks disabling group gifting
      await realPrisma.registryItem.update({
        where: { id: createdItems[0].id },
        data: { isGroupGift: true },
      });
      await expect(
        tracedAdminService.updateBatch(allIds, { isGroupGift: false }, 'RollbackAdmin')
      ).rejects.toMatchObject({ statusCode: 409 });

      const rolledBackGroupItem = await realPrisma.registryItem.findUniqueOrThrow({
        where: { id: createdItems[20].id },
      });
      expect(rolledBackGroupItem.isGroupGift).toBe(true);

      // 4. Multi-contributor unclaimItem (25 active contributors across Unsent and Sent + 2 inactive)
      const multiClaimFund = await realPrisma.registryItem.create({
        data: {
          name: '25-Contributor Honeymoon Excursion',
          description: 'Group excursion fund',
          category: 'Travel',
          itemType: 'EXPERIENCE_FUND',
          price: 2500,
          quantity: 1,
          imageId: media.id,
          isGroupGift: true,
          amountContributed: 2500,
          purchased: true,
        },
      });

      await realPrisma.contributor.createMany({
        data: [
          ...Array.from({ length: 20 }, (_, i) => ({
            registryItemId: multiClaimFund.id,
            name: `Unsent Contributor ${i + 1}`,
            email: `unsent${i + 1}@example.com`,
            amount: 100,
            refundedAmount: 0,
            status: i % 2 === 0 ? 'CONFIRMED' : 'RESERVED',
            thankYouStatus: 'Unsent',
            message: `Congrats #${i + 1}`,
          })),
          ...Array.from({ length: 5 }, (_, i) => ({
            registryItemId: multiClaimFund.id,
            name: `Thanked Contributor ${i + 1}`,
            email: `sent${i + 1}@example.com`,
            amount: 100,
            refundedAmount: 0,
            status: 'CONFIRMED',
            thankYouStatus: 'Sent',
            thankYouNote: 'Thank you so much!',
          })),
          {
            registryItemId: multiClaimFund.id,
            name: 'Historical Refunded Guest',
            amount: 100,
            refundedAmount: 100,
            status: 'REFUNDED',
            thankYouStatus: 'Sent',
          },
        ],
      });

      wireQueries.length = 0;
      const unclaimedFund = await tracedRepository.unclaimItem!(
        multiClaimFund.id,
        {},
        'UnclaimBatchAdmin'
      );
      const unclaimTxQueries = [...wireQueries];

      expect(unclaimedFund.purchased).toBe(false);
      expect(unclaimedFund.amountContributed).toBe(0);
      expect(unclaimedFund.purchaserName).toBeNull();

      // Constant query count: 1 FOR UPDATE, <= 2 Contributor UPDATEs + 1 RegistryItem UPDATE (<= 3 UPDATEs total)
      expect(unclaimTxQueries.filter((q) => /FOR UPDATE/i.test(q))).toHaveLength(1);
      expect(unclaimTxQueries.filter((q) => /^\s*UPDATE\b/i.test(q)).length).toBeLessThanOrEqual(3);
      expect(unclaimTxQueries.length).toBeLessThanOrEqual(16);

      const postUnclaimContributors = await realPrisma.contributor.findMany({
        where: { registryItemId: multiClaimFund.id },
        orderBy: { name: 'asc' },
      });
      expect(postUnclaimContributors).toHaveLength(26);

      const unsentRows = postUnclaimContributors.filter((c: any) =>
        c.name.startsWith('Unsent Contributor')
      );
      expect(unsentRows).toHaveLength(20);
      expect(
        unsentRows.every(
          (c: any) => c.status === 'CANCELLED' && c.thankYouStatus === 'Not Needed'
        )
      ).toBe(true);

      const sentRows = postUnclaimContributors.filter((c: any) =>
        c.name.startsWith('Thanked Contributor')
      );
      expect(sentRows).toHaveLength(5);
      expect(
        sentRows.every((c: any) => c.status === 'CANCELLED' && c.thankYouStatus === 'Sent')
      ).toBe(true);

      const refundedRow = postUnclaimContributors.find(
        (c: any) => c.name === 'Historical Refunded Guest'
      );
      expect(refundedRow?.status).toBe('REFUNDED');
      expect(refundedRow?.thankYouStatus).toBe('Sent');

      // Verify all 25 active contributors recorded valid SnapshotVersion entries compatible with translateContributorSnapshot
      const contributorSnapshots = await realPrisma.snapshotVersion.findMany({
        where: { entityType: 'Contributor', author: 'UnclaimBatchAdmin' },
      });
      expect(contributorSnapshots).toHaveLength(25);

      for (const snap of contributorSnapshots) {
        const liveRow = postUnclaimContributors.find((c: any) => c.id === snap.entityId);
        expect(liveRow).toBeDefined();
        const translated = translateContributorSnapshot(
          snap.data as Record<string, unknown>,
          {
            entityId: snap.entityId,
            registryItemId: multiClaimFund.id,
          }
        );
        expect(translated).not.toBeNull();
        expect(translated!.update).toEqual(
          expect.objectContaining({
            name: liveRow.name,
            email: liveRow.email,
            amount: liveRow.amount,
            status: 'CANCELLED',
            thankYouStatus: liveRow.thankYouStatus,
          })
        );
      }
    } finally {
      await tracedPrisma.$disconnect();
      await tracedPool.end();
    }
  }, 45000);
});
