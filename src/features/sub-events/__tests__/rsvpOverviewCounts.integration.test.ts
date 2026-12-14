/** @jest-environment node */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

import { Client, Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { env } from '@/env';
import { buildPostgresRuntimeConfig } from '@/lib/postgresPool';
import { SubEventService } from '../service';
import type { OverviewRsvpSummary } from '../schemas';

interface RecordedWireStatement {
  sql: string;
}

async function captureWireStatements<T>(
  run: () => Promise<T>
): Promise<{
  result: T;
  allStatements: RecordedWireStatement[];
  dataStatements: RecordedWireStatement[];
  elapsedMs: number;
}> {
  const allStatements: RecordedWireStatement[] = [];
  const originalClientQuery = Client.prototype.query;

  const querySpy = jest
    .spyOn(Client.prototype, 'query')
    .mockImplementation((function (this: Client, ...args: unknown[]) {
      const firstArg = args[0] as string | { text?: string } | undefined;
      const sqlText =
        typeof firstArg === 'string'
          ? firstArg
          : firstArg && typeof firstArg === 'object' && typeof firstArg.text === 'string'
            ? firstArg.text
            : '';

      if (sqlText.trim()) {
        allStatements.push({ sql: sqlText });
      }

      return (originalClientQuery as (...a: unknown[]) => unknown).apply(this, args);
    }) as typeof Client.prototype.query);

  const startedAt = performance.now();
  try {
    const result = await run();
    const elapsedMs = performance.now() - startedAt;
    const dataStatements = allStatements.filter((stmt) =>
      /^\s*(WITH\b|SELECT\b|INSERT\b|UPDATE\b|DELETE\b)/i.test(stmt.sql)
    );
    return { result, allStatements, dataStatements, elapsedMs };
  } finally {
    querySpy.mockRestore();
  }
}

function createFallbackClientWithoutRaw(prismaClient: PrismaClient) {
  return {
    invitationCode: prismaClient.invitationCode,
    householdMember: prismaClient.householdMember,
    subEvent: prismaClient.subEvent,
    subEventAccess: prismaClient.subEventAccess,
    subEventRsvp: prismaClient.subEventRsvp,
    subEventMemberRsvp: prismaClient.subEventMemberRsvp,
  };
}

function pickOverviewCounts(globalSummary: OverviewRsvpSummary): OverviewRsvpSummary {
  return {
    totalInvitations: globalSummary.totalInvitations,
    attendingHouseholds: globalSummary.attendingHouseholds,
    declinedHouseholds: globalSummary.declinedHouseholds,
    pendingHouseholds: globalSummary.pendingHouseholds,
    attendingHeadcount: globalSummary.attendingHeadcount,
    declinedHeadcount: globalSummary.declinedHeadcount,
    pendingHeadcount: globalSummary.pendingHeadcount,
  };
}

describe('SubEventService.getRsvpOverviewCounts (unit & PostgreSQL integration)', () => {
  let pool: Pool;
  let prismaClient: PrismaClient;
  let service: SubEventService;
  let fallbackService: SubEventService;

  const cleanDatabase = async () => {
    await prismaClient.subEventMemberRsvp.deleteMany({});
    await prismaClient.subEventRsvp.deleteMany({});
    await prismaClient.subEventAccess.deleteMany({});
    await prismaClient.householdMember.deleteMany({});
    await prismaClient.contributor.deleteMany({});
    await prismaClient.registryItem.deleteMany({});
    await prismaClient.invitationCode.deleteMany({});
    await prismaClient.subEvent.deleteMany({});
    await prismaClient.media.deleteMany({});
  };

  beforeAll(async () => {
    const { poolConfig, adapterOptions } = buildPostgresRuntimeConfig(env.DATABASE_URL);
    pool = new Pool(poolConfig);
    const adapter = new PrismaPg(pool, adapterOptions);
    prismaClient = new PrismaClient({ adapter });
    service = new SubEventService(prismaClient);
    fallbackService = new SubEventService(createFallbackClientWithoutRaw(prismaClient));
  });

  afterAll(async () => {
    await cleanDatabase();
    await prismaClient.$disconnect();
    await pool.end();
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  it('returns all zeros for both $queryRaw and fallback paths when no invitations exist', async () => {
    const [rawCounts, fallbackCounts, fullSummary] = await Promise.all([
      service.getRsvpOverviewCounts(),
      fallbackService.getRsvpOverviewCounts(),
      service.getRsvpSummary(),
    ]);

    const expected: OverviewRsvpSummary = {
      totalInvitations: 0,
      attendingHouseholds: 0,
      declinedHouseholds: 0,
      pendingHouseholds: 0,
      attendingHeadcount: 0,
      declinedHeadcount: 0,
      pendingHeadcount: 0,
    };

    expect(rawCounts).toEqual(expected);
    expect(fallbackCounts).toEqual(expected);
    expect(pickOverviewCounts(fullSummary.global)).toEqual(expected);
  });

  it('matches getRsvpSummary().global across relational, legacy extraFields, declined, pending, sample, and address-collection invitations', async () => {
    const [ceremony, reception] = await Promise.all([
      prismaClient.subEvent.create({ data: { title: 'Ceremony' } }),
      prismaClient.subEvent.create({ data: { title: 'Reception' } }),
    ]);

    // 1. Relational attending across 2 events: 3 members attending Ceremony (max +2), 2 attending Reception (+1)
    const invRelationalAttending = await prismaClient.invitationCode.create({
      data: {
        code: 'REL-ATT',
        guestName: 'Alice Relational',
        used: true,
        plusOneAllocations: 2,
        members: {
          create: [
            { fullName: 'Alice Relational', role: 'PRIMARY', displayOrder: 0 },
            { fullName: 'Bob Relational', role: 'COMPANION', displayOrder: 1 },
            { fullName: 'Charlie Relational', role: 'CHILD', displayOrder: 2 },
          ],
        },
      },
      include: { members: { orderBy: { displayOrder: 'asc' } } },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: invRelationalAttending.id,
        status: 'attending',
        plusOneCount: 0,
        memberRsvps: {
          create: invRelationalAttending.members.map((m) => ({
            householdMemberId: m.id,
            status: 'attending',
          })),
        },
      },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: reception.id,
        invitationCodeId: invRelationalAttending.id,
        status: 'attending',
        plusOneCount: 0,
        memberRsvps: {
          create: [
            { householdMemberId: invRelationalAttending.members[0].id, status: 'attending' },
            { householdMemberId: invRelationalAttending.members[1].id, status: 'attending' },
            { householdMemberId: invRelationalAttending.members[2].id, status: 'declined' },
          ],
        },
      },
    });

    // 2. Relational declined household with 3 members (allocatedPlusOnes = max(0, 3-1, 1) = 2 -> declinedHeadcount += 3)
    const invRelationalDeclined = await prismaClient.invitationCode.create({
      data: {
        code: 'REL-DEC',
        guestName: 'Dana Declined',
        used: true,
        plusOneAllocations: 1,
        members: {
          create: [
            { fullName: 'Dana Declined', role: 'PRIMARY', displayOrder: 0 },
            { fullName: 'Eli Declined', role: 'COMPANION', displayOrder: 1 },
            { fullName: 'Fay Declined', role: 'CHILD', displayOrder: 2 },
          ],
        },
      },
      include: { members: true },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: invRelationalDeclined.id,
        status: 'declined',
        memberRsvps: {
          create: invRelationalDeclined.members.map((m) => ({
            householdMemberId: m.id,
            status: 'declined',
          })),
        },
      },
    });

    // 3. Mixed sub-event statuses: declined Ceremony + pending Reception => overall pending
    const invMixedPending = await prismaClient.invitationCode.create({
      data: {
        code: 'MIX-PEND',
        guestName: 'Grace Pending',
        plusOneAllocations: 2,
      },
    });
    await prismaClient.subEventRsvp.createMany({
      data: [
        { subEventId: ceremony.id, invitationCodeId: invMixedPending.id, status: 'declined' },
        { subEventId: reception.id, invitationCodeId: invMixedPending.id, status: 'pending' },
      ],
    });

    // 4. Legacy SubEventRsvp without memberRsvps (plusOneCount = 2 => attendingHeadcount += 3)
    const invLegacyRsvp = await prismaClient.invitationCode.create({
      data: {
        code: 'LEG-RSVP',
        guestName: 'Henry Legacy',
        used: true,
        plusOneAllocations: 2,
      },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: invLegacyRsvp.id,
        status: 'attending',
        plusOneCount: 2,
      },
    });

    // 5. No SubEventRsvp: extraFields.attendanceStatus = 'attending', extraFields.plusOneCount = 1.8 (floored to 1)
    await prismaClient.invitationCode.create({
      data: {
        code: 'EF-ATT-COUNT',
        guestName: 'Ivy ExtraCount',
        used: false,
        extraFields: { attendanceStatus: 'attending', plusOneCount: 1.8 },
      },
    });

    // 6. No SubEventRsvp: extraFields.rsvpStatus = 'YES', extraFields.attendingPlusOneCount = 2
    await prismaClient.invitationCode.create({
      data: {
        code: 'EF-ATT-ALT',
        guestName: 'Jack ExtraAlt',
        used: false,
        extraFields: { rsvpStatus: ' YES ', attendingPlusOneCount: 2 },
      },
    });

    // 7. No SubEventRsvp: extraFields.attending = true, extraFields.plusOneNames with blanks
    await prismaClient.invitationCode.create({
      data: {
        code: 'EF-ATT-NAMES',
        guestName: 'Kara Names',
        used: false,
        plusOneFirstName: 'IgnoredFirst',
        extraFields: { attending: true, plusOneNames: ['Guest A', '   ', 'Guest B'] },
      },
    });

    // 8. No SubEventRsvp: extraFields.plusOneNames = [] (empty array prevents fallback to plusOneFirstName!)
    await prismaClient.invitationCode.create({
      data: {
        code: 'EF-EMPTY-NAMES',
        guestName: 'Leo EmptyNames',
        used: true,
        plusOneFirstName: 'ShouldNotCount',
        extraFields: { plusOneNames: [] },
      },
    });

    // 9. No SubEventRsvp: used = true, no extraFields, plusOneFirstName set => +1
    await prismaClient.invitationCode.create({
      data: {
        code: 'USED-PLUSONE',
        guestName: 'Mia Used',
        used: true,
        plusOneFirstName: 'Noah',
      },
    });

    // 10. No SubEventRsvp: extraFields.attendance = false (boolean declined)
    await prismaClient.invitationCode.create({
      data: {
        code: 'EF-DEC-BOOL',
        guestName: 'Owen DeclinedBool',
        used: true,
        plusOneAllocations: 1,
        extraFields: { attendance: false },
      },
    });

    // 11. No SubEventRsvp: extraFields.status = 'No' (string declined)
    await prismaClient.invitationCode.create({
      data: {
        code: 'EF-DEC-STR',
        guestName: 'Paula DeclinedStr',
        used: false,
        plusOneAllocations: 0,
        extraFields: { status: ' No ' },
      },
    });

    // 12. No SubEventRsvp: used = false, no extraFields => pending
    await prismaClient.invitationCode.create({
      data: {
        code: 'PEND-DEFAULT',
        guestName: 'Quinn PendingDefault',
        used: false,
        plusOneAllocations: 1,
      },
    });

    // 13. Excluded: address-collection tag (case-insensitive with whitespace)
    await prismaClient.invitationCode.create({
      data: {
        code: 'ADDR-COLLECT',
        guestName: 'Rita AddressOnly',
        used: true,
        partyTags: ['VIP', ' Address-Collection '],
      },
    });

    // 14. Excluded: isSample = true
    await prismaClient.invitationCode.create({
      data: {
        code: 'SAMPLE-INV',
        guestName: 'Sam Sample',
        used: true,
        isSample: true,
      },
    });

    const rawCapture = await captureWireStatements(() => service.getRsvpOverviewCounts());
    const fallbackCounts = await fallbackService.getRsvpOverviewCounts();
    const fullSummary = await service.getRsvpSummary();
    const expected = pickOverviewCounts(fullSummary.global);

    // Single SQL statement in $queryRaw fast path
    expect(rawCapture.dataStatements.length).toBe(1);
    expect(rawCapture.result).toEqual(expected);
    expect(fallbackCounts).toEqual(expected);

    // Sanity-check exact hand-calculated counts for all 12 included invitations:
    // Attending (7):
    //   1. REL-ATT: 1 + 2 = 3
    //   4. LEG-RSVP: 1 + 2 = 3
    //   5. EF-ATT-COUNT: 1 + 1 = 2
    //   6. EF-ATT-ALT: 1 + 2 = 3
    //   7. EF-ATT-NAMES: 1 + 2 = 3
    //   8. EF-EMPTY-NAMES: 1 + 0 = 1
    //   9. USED-PLUSONE: 1 + 1 = 2
    //   => attendingHouseholds = 7, attendingHeadcount = 17
    // Declined (3):
    //   2. REL-DEC: 1 + 2 = 3
    //  10. EF-DEC-BOOL: 1 + 1 = 2
    //  11. EF-DEC-STR: 1 + 0 = 1
    //   => declinedHouseholds = 3, declinedHeadcount = 6
    // Pending (2):
    //   3. MIX-PEND: 1 + 2 = 3
    //  12. PEND-DEFAULT: 1 + 1 = 2
    //   => pendingHouseholds = 2, pendingHeadcount = 5
    expect(rawCapture.result).toEqual({
      totalInvitations: 12,
      attendingHouseholds: 7,
      declinedHouseholds: 3,
      pendingHouseholds: 2,
      attendingHeadcount: 17,
      declinedHeadcount: 6,
      pendingHeadcount: 5,
    });
  });

  it('reduces query count and latency on a seeded 500-invitation, 5-sub-event, 200-registry-item dataset', async () => {
    const media = await prismaClient.media.create({
      data: {
        url: '/uploads/bench-item.jpg',
      },
    });

    const subEvents = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        prismaClient.subEvent.create({
          data: { title: `Event ${idx + 1}` },
        })
      )
    );

    const invitationRows = Array.from({ length: 500 }, (_, i) => ({
      id: `bench-inv-${i}`,
      code: `BENCH-${String(i).padStart(4, '0')}`,
      guestName: `Guest ${i}`,
      used: i % 3 !== 2,
      plusOneAllocations: i % 3,
      partyTags: i % 50 === 0 ? ['address-collection'] : ['family'],
      isSample: false,
    }));
    await prismaClient.invitationCode.createMany({ data: invitationRows });

    const rsvpRows: Array<{
      subEventId: string;
      invitationCodeId: string;
      status: string;
      plusOneCount: number;
    }> = [];
    for (let i = 0; i < 400; i++) {
      const status = i % 3 === 0 ? 'attending' : i % 3 === 1 ? 'declined' : 'pending';
      for (const se of subEvents) {
        rsvpRows.push({
          subEventId: se.id,
          invitationCodeId: `bench-inv-${i}`,
          status,
          plusOneCount: status === 'attending' ? i % 2 : 0,
        });
      }
    }
    await prismaClient.subEventRsvp.createMany({ data: rsvpRows });

    const registryRows = Array.from({ length: 200 }, (_, i) => ({
      name: `Item ${i}`,
      description: `Bench item ${i}`,
      category: 'Kitchen',
      price: 100 + i,
      imageId: media.id,
      purchased: i % 3 === 0,
      isMostWanted: i % 4 === 0,
      amountContributed: i % 3 === 0 ? 100 + i : 25,
      isSample: false,
    }));
    await prismaClient.registryItem.createMany({ data: registryRows });

    // Refresh planner statistics for the freshly seeded tables before benchmarking
    await prismaClient.$executeRaw(
      Prisma.sql`ANALYZE "InvitationCode", "SubEventRsvp", "RegistryItem"`
    );

    // Warm up query planner
    await service.getRsvpOverviewCounts();
    await service.getRsvpSummary();

    const beforeCapture = await captureWireStatements(async () => {
      const [summary, agg, claimed, wanted] = await Promise.all([
        service.getRsvpSummary(),
        prismaClient.registryItem.aggregate({
          where: { isSample: false },
          _sum: { amountContributed: true },
          _count: { _all: true },
        }),
        prismaClient.registryItem.count({
          where: { isSample: false, purchased: true },
        }),
        prismaClient.registryItem.count({
          where: { isSample: false, isMostWanted: true },
        }),
      ]);
      return {
        rsvp: pickOverviewCounts(summary.global),
        totalItems: agg._count._all,
        claimedItems: claimed,
        mostWantedCount: wanted,
        totalFundedAmount: Math.round(Number(agg._sum.amountContributed ?? 0) * 100) / 100,
      };
    });

    const afterCapture = await captureWireStatements(async () => {
      const [counts, groups] = await Promise.all([
        service.getRsvpOverviewCounts(),
        prismaClient.registryItem.groupBy({
          by: ['purchased', 'isMostWanted'],
          where: { isSample: false },
          _count: { _all: true },
          _sum: { amountContributed: true },
        }),
      ]);
      let totalItems = 0;
      let claimedItems = 0;
      let mostWantedCount = 0;
      let totalFundedRaw = 0;
      for (const g of groups) {
        const count = g._count?._all ?? 0;
        totalItems += count;
        if (g.purchased) claimedItems += count;
        if (g.isMostWanted) mostWantedCount += count;
        totalFundedRaw += Number(g._sum?.amountContributed ?? 0);
      }
      return {
        rsvp: counts,
        totalItems,
        claimedItems,
        mostWantedCount,
        totalFundedAmount: Math.round(totalFundedRaw * 100) / 100,
      };
    });

    expect(afterCapture.result).toEqual(beforeCapture.result);
    expect(afterCapture.dataStatements.length).toBe(2);
    expect(beforeCapture.dataStatements.length).toBeGreaterThan(afterCapture.dataStatements.length);
    console.info(
      `[overview-summary benchmark] before: ${beforeCapture.dataStatements.length} queries in ${beforeCapture.elapsedMs.toFixed(2)}ms | after: ${afterCapture.dataStatements.length} queries in ${afterCapture.elapsedMs.toFixed(2)}ms`
    );
  }, 30_000);

  it('counts stale parent SubEventRsvp.status=attending with all declined memberRsvps as declined while preserving legacy member_rsvp_total=0 attending rows', async () => {
    const ceremony = await prismaClient.subEvent.create({ data: { title: 'Ceremony' } });

    // Stale parent row: parent status='attending', but every SubEventMemberRsvp is 'declined'
    const staleInvite = await prismaClient.invitationCode.create({
      data: {
        code: 'STALE-ATT',
        guestName: 'Stale Primary',
        used: true,
        plusOneAllocations: 1,
        members: {
          create: [
            { fullName: 'Stale Primary', role: 'PRIMARY', displayOrder: 0 },
          ],
        },
      },
      include: { members: true },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: staleInvite.id,
        status: 'attending',
        plusOneCount: 1,
        memberRsvps: {
          create: [
            { householdMemberId: staleInvite.members[0].id, status: 'declined' },
          ],
        },
      },
    });

    // Legacy row: member_rsvp_total = 0 and parent status = 'attending'
    const legacyInvite = await prismaClient.invitationCode.create({
      data: {
        code: 'LEGACY-ATT',
        guestName: 'Legacy Primary',
        used: true,
        plusOneAllocations: 1,
      },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: legacyInvite.id,
        status: 'attending',
        plusOneCount: 1,
      },
    });

    const [rawCounts, fallbackCounts, fullSummary] = await Promise.all([
      service.getRsvpOverviewCounts(),
      fallbackService.getRsvpOverviewCounts(),
      service.getRsvpSummary(),
    ]);

    const expected: OverviewRsvpSummary = {
      totalInvitations: 2,
      attendingHouseholds: 1,
      declinedHouseholds: 1,
      pendingHouseholds: 0,
      attendingHeadcount: 2,
      declinedHeadcount: 2,
      pendingHeadcount: 0,
    };

    expect(rawCounts).toEqual(expected);
    expect(fallbackCounts).toEqual(expected);
    expect(pickOverviewCounts(fullSummary.global)).toEqual(expected);
  });
});
