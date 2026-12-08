/**
 * @jest-environment node
 */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  generateSampleData,
  purgeSampleData,
  getSampleDataStatus,
} from '../generator';
import { ARCHETYPE_PRESETS, type ArchetypeId } from '../archetypes';
import { buildArchetypeSeedData, SAMPLE_SUBEVENT_ID_PREFIX } from '../builder';

describe('Sample Data Generator & Purge', () => {
  beforeEach(async () => {
    // Clean up sample records before each test
    await purgeSampleData();
  });

  afterAll(async () => {
    await purgeSampleData();
    await prisma.$disconnect();
  });

  test('getSampleDataStatus returns false when no sample data exists', async () => {
    const status = await getSampleDataStatus();
    expect(status.hasSampleData).toBe(false);
    expect(status.counts.registry).toBe(0);
    expect(status.counts.guests).toBe(0);
    expect(status.counts.seating).toBe(0);
    expect(status.counts.weddingParty).toBe(0);
    expect(status.counts.attractions).toBe(0);
    expect(status.counts.faqs).toBe(0);
  });

  test('generateSampleData generates tagged records for classic archetype preset', async () => {
    const result = await generateSampleData({
      archetype: 'classic',
      modules: ['registry', 'guests', 'seating', 'weddingParty', 'attractions', 'faqs'],
    });

    expect(result.success).toBe(true);
    expect(result.archetype).toBe('classic');
    expect(result.createdCounts.registry).toBe(ARCHETYPE_PRESETS.classic.registryItems.length);
    expect(result.createdCounts.guests).toBe(ARCHETYPE_PRESETS.classic.guests.length);
    expect(result.createdCounts.seating).toBe(ARCHETYPE_PRESETS.classic.seatingTables.length);
    expect(result.createdCounts.weddingParty).toBe(ARCHETYPE_PRESETS.classic.weddingParty.length);
    expect(result.createdCounts.attractions).toBe(ARCHETYPE_PRESETS.classic.attractions.length);
    expect(result.createdCounts.faqs).toBe(ARCHETYPE_PRESETS.classic.faqs.length);

    const status = await getSampleDataStatus();
    expect(status.hasSampleData).toBe(true);
    expect(status.counts.registry).toBe(ARCHETYPE_PRESETS.classic.registryItems.length);
    expect(status.counts.faqs).toBe(ARCHETYPE_PRESETS.classic.faqs.length);

    // Verify records are tagged with isSample = true
    const sampleItems = await prisma.registryItem.findMany({ where: { isSample: true } });
    expect(sampleItems.length).toBe(ARCHETYPE_PRESETS.classic.registryItems.length);

    const sampleFaqs = await prisma.contentNode.findMany({ where: { type: 'FAQ' } });
    const taggedSampleFaqs = sampleFaqs.filter(
      (f) => (f.data as Record<string, unknown> | null)?.isSample === true
    );
    expect(taggedSampleFaqs.length).toBe(ARCHETYPE_PRESETS.classic.faqs.length);
  });

  test('generateSampleData generates destination archetype preset records', async () => {
    const result = await generateSampleData({
      archetype: 'destination',
      modules: ['registry', 'guests', 'seating'],
    });

    expect(result.success).toBe(true);
    expect(result.createdCounts.registry).toBe(ARCHETYPE_PRESETS.destination.registryItems.length);
    expect(result.createdCounts.guests).toBe(ARCHETYPE_PRESETS.destination.guests.length);
    expect(result.createdCounts.seating).toBe(ARCHETYPE_PRESETS.destination.seatingTables.length);
    expect(result.createdCounts.weddingParty).toBe(0);
    expect(result.createdCounts.attractions).toBe(0);
  });

  test('purgeSampleData deletes sample records while preserving non-sample records', async () => {
    // Create a real non-sample registry item and invitation code
    const realMedia = await prisma.media.create({
      data: {
        url: '/images/real-item.jpg',
        altText: 'Real Item',
        isSample: false,
      },
    });

    const realItem = await prisma.registryItem.create({
      data: {
        name: 'Real Custom Registry Item',
        description: 'User created item',
        category: 'Kitchen',
        price: 100,
        imageId: realMedia.id,
        isSample: false,
      },
    });

    await prisma.invitationCode.deleteMany({ where: { code: 'REALGUEST123' } });

    const realGuest = await prisma.invitationCode.create({
      data: {
        guestName: 'Real Guest',
        code: 'REALGUEST123',
        isSample: false,
      },
    });

    const realFaq = await prisma.contentNode.create({
      data: {
        type: 'FAQ',
        tags: ['Homepage', 'FAQ'],
        data: {
          question: 'Real couple custom FAQ?',
          answer: 'Parking is complimentary at the north lot.',
          category: 'Venue',
          isVisible: true,
          isSample: false,
        },
      },
    });

    // Generate sample data
    await generateSampleData({
      archetype: 'romantic',
      modules: ['registry', 'guests', 'seating', 'weddingParty', 'attractions', 'faqs'],
    });

    const statusBefore = await getSampleDataStatus();
    expect(statusBefore.hasSampleData).toBe(true);
    expect(statusBefore.counts.faqs).toBe(ARCHETYPE_PRESETS.romantic.faqs.length);

    // Purge sample data
    const purgeResult = await purgeSampleData();
    expect(purgeResult.success).toBe(true);

    const statusAfter = await getSampleDataStatus();
    expect(statusAfter.hasSampleData).toBe(false);
    expect(statusAfter.counts.faqs).toBe(0);

    // Verify non-sample records still exist intact
    const foundRealItem = await prisma.registryItem.findUnique({ where: { id: realItem.id } });
    expect(foundRealItem).not.toBeNull();
    expect(foundRealItem?.name).toBe('Real Custom Registry Item');

    const foundRealGuest = await prisma.invitationCode.findUnique({ where: { id: realGuest.id } });
    expect(foundRealGuest).not.toBeNull();
    expect(foundRealGuest?.guestName).toBe('Real Guest');

    const foundRealFaq = await prisma.contentNode.findUnique({ where: { id: realFaq.id } });
    expect(foundRealFaq).not.toBeNull();
    expect((foundRealFaq?.data as Record<string, unknown>)?.question).toBe('Real couple custom FAQ?');

    // Clean up test non-sample records
    await prisma.contentNode.delete({ where: { id: realFaq.id } });
    await prisma.registryItem.delete({ where: { id: realItem.id } });
    await prisma.invitationCode.delete({ where: { id: realGuest.id } });
    await prisma.media.delete({ where: { id: realMedia.id } });
  });

  test('generateSampleData seeds photos, sub-events, contributors, and media from shared builder and purges cleanly', async () => {
    const result = await generateSampleData({
      archetype: 'classic',
    });

    expect(result.success).toBe(true);
    expect(result.createdCounts.photos).toBe(ARCHETYPE_PRESETS.classic.photos.length);
    expect(result.createdCounts.subEvents).toBe(
      ARCHETYPE_PRESETS.classic.subEvents.length
    );

    const status = await getSampleDataStatus();
    expect(status.hasSampleData).toBe(true);
    expect(status.counts.photos).toBe(ARCHETYPE_PRESETS.classic.photos.length);
    expect(status.counts.subEvents).toBe(ARCHETYPE_PRESETS.classic.subEvents.length);

    const contributors = await prisma.contributor.findMany({
      where: { registryItem: { isSample: true } },
    });
    expect(contributors.length).toBeGreaterThan(0);

    const seededReception = await prisma.subEvent.findUnique({
      where: { id: 'sample-subevent-classic-reception' },
      include: { rsvps: true },
    });
    expect(seededReception).not.toBeNull();
    expect(Array.isArray(seededReception?.mealOptions)).toBe(true);
    expect((seededReception?.mealOptions as unknown[]).length).toBeGreaterThan(0);
    expect(seededReception?.rsvps.length).toBeGreaterThan(0);

    await purgeSampleData();

    const afterPurge = await getSampleDataStatus();
    expect(afterPurge.hasSampleData).toBe(false);
    expect(afterPurge.counts.photos).toBe(0);
    expect(afterPurge.counts.subEvents).toBe(0);

    const remainingSampleMedia = await prisma.media.count({
      where: { isSample: true },
    });
    expect(remainingSampleMedia).toBe(0);
  });

  test.each<ArchetypeId>(['classic', 'destination', 'romantic'])(
    'generateSampleData(%s) batches inserts in one transaction with <= 28 queries and deterministic IDs',
    async (archetype) => {
      const countsByOp: Record<string, number> = {
        deleteMany: 0,
        createMany: 0,
        create: 0,
        count: 0,
      };
      const topLevelCountSpies = [
        jest.spyOn(prisma.registryItem, 'count'),
        jest.spyOn(prisma.externalRegistry, 'count'),
        jest.spyOn(prisma.invitationCode, 'count'),
        jest.spyOn(prisma.seatingTable, 'count'),
        jest.spyOn(prisma.weddingPartyMember, 'count'),
        jest.spyOn(prisma.attraction, 'count'),
        jest.spyOn(prisma.contentNode, 'count'),
        jest.spyOn(prisma.subEvent, 'count'),
      ];

      const originalTransaction = prisma.$transaction.bind(prisma);
      let transactionCalls = 0;

      const wrapTxClient = (tx: Prisma.TransactionClient): Prisma.TransactionClient =>
        new Proxy(tx, {
          get(target, modelProp, receiver) {
            const delegate = Reflect.get(target, modelProp, receiver);
            if (!delegate || typeof delegate !== 'object') {
              return delegate;
            }
            return new Proxy(delegate as Record<string, unknown>, {
              get(delegateTarget, opProp, delegateReceiver) {
                const fn = Reflect.get(delegateTarget, opProp, delegateReceiver);
                if (
                  typeof fn === 'function' &&
                  typeof opProp === 'string' &&
                  opProp in countsByOp
                ) {
                  return (...args: unknown[]) => {
                    countsByOp[opProp] += 1;
                    return (fn as (..._args: unknown[]) => unknown).apply(
                      delegateTarget,
                      args
                    );
                  };
                }
                return fn;
              },
            });
          },
        });

      const txSpy = jest
        .spyOn(prisma, '$transaction')
        .mockImplementation(((arg: unknown, options?: unknown) => {
          transactionCalls += 1;
          if (typeof arg === 'function') {
            return originalTransaction(
              (tx) =>
                (arg as (_tx: Prisma.TransactionClient) => Promise<unknown>)(
                  wrapTxClient(tx)
                ),
              options as Parameters<typeof originalTransaction>[1]
            );
          }
          return originalTransaction(
            arg as Parameters<typeof originalTransaction>[0]
          );
        }) as typeof prisma.$transaction);

      try {
        const result = await generateSampleData({ archetype });
        const seed = buildArchetypeSeedData(archetype);

        expect(result.success).toBe(true);
        expect(result.archetype).toBe(archetype);
        expect(transactionCalls).toBe(1);
        expect(countsByOp.count).toBe(0);
        for (const spy of topLevelCountSpies) {
          expect(spy).not.toHaveBeenCalled();
        }
        expect(countsByOp.create).toBe(0);
        expect(countsByOp.deleteMany).toBe(14);
        expect(countsByOp.createMany).toBeLessThanOrEqual(14);
        expect(countsByOp.deleteMany + countsByOp.createMany).toBeLessThanOrEqual(28);

        expect(result.createdCounts).toEqual({
          registry: seed.registryItems.length,
          externalRegistries: seed.externalRegistries.length,
          guests: seed.guests.length,
          seating: seed.seatingTables.length,
          weddingParty: seed.weddingParty.length,
          attractions: seed.attractions.length,
          faqs: seed.faqNodes.length,
          photos: seed.publicPhotos.length + seed.pendingPhotos.length,
          subEvents: seed.subEvents.length,
        });

        const [
          seededTables,
          seededGuests,
          seededMembers,
          seededItems,
          seededContributors,
          seededExternalRegistries,
          seededParty,
          seededAttractions,
          seededContentNodes,
          seededSubEvents,
          seededAccesses,
          seededRsvps,
          seededMemberRsvps,
        ] = await Promise.all([
          prisma.seatingTable.findMany({ where: { isSample: true } }),
          prisma.invitationCode.findMany({ where: { isSample: true } }),
          prisma.householdMember.findMany({
            where: { invitationCode: { isSample: true } },
          }),
          prisma.registryItem.findMany({ where: { isSample: true } }),
          prisma.contributor.findMany({
            where: { registryItem: { isSample: true } },
          }),
          prisma.externalRegistry.findMany({ where: { isSample: true } }),
          prisma.weddingPartyMember.findMany({ where: { isSample: true } }),
          prisma.attraction.findMany({ where: { isSample: true } }),
          prisma.contentNode.findMany({
            where: { data: { path: ['isSample'], equals: true } },
          }),
          prisma.subEvent.findMany({
            where: { id: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX } },
          }),
          prisma.subEventAccess.findMany({
            where: { subEventId: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX } },
          }),
          prisma.subEventRsvp.findMany({
            where: { subEventId: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX } },
          }),
          prisma.subEventMemberRsvp.findMany({
            where: {
              subEventRsvp: {
                subEventId: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX },
              },
            },
          }),
        ]);

        expect(seededTables.map((r) => r.id).sort()).toEqual(
          seed.seatingTables.map((r) => r.id).sort()
        );
        expect(seededGuests.map((r) => r.id).sort()).toEqual(
          seed.guests.map((r) => r.id).sort()
        );
        expect(seededMembers.map((r) => r.id).sort()).toEqual(
          seed.guests.flatMap((g) => g.members ?? []).map((m) => m.id).sort()
        );
        expect(seededItems.map((r) => r.id).sort()).toEqual(
          seed.registryItems.map((r) => r.id).sort()
        );
        expect(seededContributors.map((r) => r.id).sort()).toEqual(
          seed.registryItems.flatMap((i) => i.contributors).map((c) => c.id).sort()
        );
        expect(seededExternalRegistries.map((r) => r.id).sort()).toEqual(
          seed.externalRegistries.map((r) => r.id).sort()
        );
        expect(seededParty.map((r) => r.id).sort()).toEqual(
          seed.weddingParty.map((r) => r.id).sort()
        );
        expect(seededAttractions.map((r) => r.id).sort()).toEqual(
          seed.attractions.map((r) => r.id).sort()
        );
        const expectedContentNodeIds = [
          ...seed.faqNodes,
          ...seed.publicPhotos,
          ...seed.pendingPhotos,
          ...seed.logisticsNodes,
        ]
          .map((n) => n.id)
          .sort();
        expect(seededContentNodes.map((r) => r.id).sort()).toEqual(
          expectedContentNodeIds
        );
        expect(seededSubEvents.map((r) => r.id).sort()).toEqual(
          seed.subEvents.map((e) => e.id).sort()
        );
        expect(seededAccesses.map((r) => r.id).sort()).toEqual(
          seed.subEvents.flatMap((e) => e.accesses).map((a) => a.id).sort()
        );
        expect(seededRsvps.map((r) => r.id).sort()).toEqual(
          seed.subEvents.flatMap((e) => e.rsvps).map((r) => r.id).sort()
        );
        expect(seededMemberRsvps.map((r) => r.id).sort()).toEqual(
          seed.subEvents
            .flatMap((e) => e.rsvps)
            .flatMap((r) => r.memberRsvps)
            .map((mr) => mr.id)
            .sort()
        );
      } finally {
        txSpy.mockRestore();
        for (const spy of topLevelCountSpies) {
          spy.mockRestore();
        }
      }
    }
  );

  test('generateSampleData preserves cross-module FK guards for partial module subsets', async () => {
    const result = await generateSampleData({
      archetype: 'classic',
      modules: ['guests', 'registry', 'subEvents'],
    });

    expect(result.success).toBe(true);
    expect(result.createdCounts.seating).toBe(0);
    expect(result.createdCounts.guests).toBeGreaterThan(0);
    expect(result.createdCounts.registry).toBeGreaterThan(0);
    expect(result.createdCounts.subEvents).toBeGreaterThan(0);

    const guests = await prisma.invitationCode.findMany({
      where: { isSample: true },
    });
    expect(guests.every((g) => g.tableId === null && g.seatNumber === null)).toBe(true);
    expect(guests.every((g) => g.plusOneSeatNumbers.length === 0)).toBe(true);

    // Now seed registry + subEvents without guests: contributors should have null invitationCodeId
    // and subEventAccess / subEventRsvp should be skipped cleanly.
    const noGuestsResult = await generateSampleData({
      archetype: 'classic',
      modules: ['registry', 'subEvents'],
    });
    expect(noGuestsResult.createdCounts.guests).toBe(0);
    expect(noGuestsResult.createdCounts.registry).toBeGreaterThan(0);
    expect(noGuestsResult.createdCounts.subEvents).toBeGreaterThan(0);

    const contributors = await prisma.contributor.findMany({
      where: { registryItem: { isSample: true } },
    });
    expect(contributors.length).toBeGreaterThan(0);
    expect(contributors.every((c) => c.invitationCodeId === null)).toBe(true);

    const accesses = await prisma.subEventAccess.findMany({
      where: { subEventId: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX } },
    });
    const rsvps = await prisma.subEventRsvp.findMany({
      where: { subEventId: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX } },
    });
    expect(accesses.length).toBe(0);
    expect(rsvps.length).toBe(0);
  });

  test('generateSampleData rolls back purge and partial inserts if a batch insert fails', async () => {
    // Seed initial classic sample data
    const initial = await generateSampleData({ archetype: 'classic' });
    expect(initial.success).toBe(true);

    const initialStatus = await getSampleDataStatus();
    const initialRegistryIds = (
      await prisma.registryItem.findMany({
        where: { isSample: true },
        select: { id: true },
      })
    )
      .map((r) => r.id)
      .sort();
    const initialGuestIds = (
      await prisma.invitationCode.findMany({
        where: { isSample: true },
        select: { id: true },
      })
    )
      .map((g) => g.id)
      .sort();
    expect(initialRegistryIds.length).toBeGreaterThan(0);
    expect(initialGuestIds.length).toBeGreaterThan(0);

    // Inject a failure during a mid-transaction createMany call after purgeSampleDataInTx has run
    const originalTransaction = prisma.$transaction.bind(prisma);
    const txSpy = jest
      .spyOn(prisma, '$transaction')
      .mockImplementation(((arg: unknown, options?: unknown) => {
        if (typeof arg === 'function') {
          return originalTransaction(
            (tx) => {
              const failingTx = new Proxy(tx, {
                get(target, prop, receiver) {
                  if (prop === 'subEvent') {
                    const delegate = Reflect.get(target, prop, receiver);
                    return new Proxy(delegate as unknown as Record<string, unknown>, {
                      get(delegateTarget, opProp, delegateReceiver) {
                        if (opProp === 'createMany') {
                          return () =>
                            Promise.reject(
                              new Error('Simulated batch insert failure')
                            );
                        }
                        return Reflect.get(delegateTarget, opProp, delegateReceiver);
                      },
                    });
                  }
                  return Reflect.get(target, prop, receiver);
                },
              });
              return (arg as (_tx: Prisma.TransactionClient) => Promise<unknown>)(
                failingTx
              );
            },
            options as Parameters<typeof originalTransaction>[1]
          );
        }
        return originalTransaction(
          arg as Parameters<typeof originalTransaction>[0]
        );
      }) as typeof prisma.$transaction);

    try {
      await expect(
        generateSampleData({ archetype: 'destination' })
      ).rejects.toThrow('Simulated batch insert failure');
    } finally {
      txSpy.mockRestore();
    }

    // Verify all prior classic sample records survived intact and no destination records were persisted
    const statusAfterFailure = await getSampleDataStatus();
    expect(statusAfterFailure).toEqual(initialStatus);

    const registryIdsAfterFailure = (
      await prisma.registryItem.findMany({
        where: { isSample: true },
        select: { id: true },
      })
    )
      .map((r) => r.id)
      .sort();
    const guestIdsAfterFailure = (
      await prisma.invitationCode.findMany({
        where: { isSample: true },
        select: { id: true },
      })
    )
      .map((g) => g.id)
      .sort();

    expect(registryIdsAfterFailure).toEqual(initialRegistryIds);
    expect(guestIdsAfterFailure).toEqual(initialGuestIds);
  });
});
