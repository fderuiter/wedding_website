/** @jest-environment node */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

import { Client, Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { env } from '@/env';
import { buildPostgresRuntimeConfig } from '@/lib/postgresPool';
import { SubEventService } from '../service';
import type { RsvpSummaryResponse } from '../schemas';

interface RecordedWireStatement {
  sql: string;
  rowCount: number;
  rows: unknown[];
}

async function captureWireStatements<T>(
  run: () => Promise<T>
): Promise<{
  result: T;
  allStatements: RecordedWireStatement[];
  dataStatements: RecordedWireStatement[];
  totalRowsTransferred: number;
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

      const record: RecordedWireStatement | null = sqlText.trim()
        ? { sql: sqlText, rowCount: 0, rows: [] }
        : null;
      if (record) {
        allStatements.push(record);
      }

      const lastIdx = args.length - 1;
      if (record && typeof args[lastIdx] === 'function') {
        const origCb = args[lastIdx] as (err: unknown, res?: { rows?: unknown[] }) => void;
        args[lastIdx] = (err: unknown, res?: { rows?: unknown[] }) => {
          if (!err && res && Array.isArray(res.rows)) {
            record.rowCount = res.rows.length;
            record.rows = res.rows;
          }
          return origCb(err, res);
        };
      }

      const ret = (originalClientQuery as (...a: unknown[]) => unknown).apply(this, args);

      if (record && ret) {
        if (typeof (ret as Promise<unknown>).then === 'function') {
          void (ret as Promise<{ rows?: unknown[] }>).then(
            (res) => {
              if (res && Array.isArray(res.rows) && record.rowCount === 0) {
                record.rowCount = res.rows.length;
                record.rows = res.rows;
              }
            },
            () => {
              // ignore rejected query in observer
            }
          );
        } else if (typeof (ret as { on?: unknown }).on === 'function') {
          (ret as { on: (event: string, listener: (row: unknown) => void) => void }).on(
            'row',
            (row: unknown) => {
              record.rowCount += 1;
              record.rows.push(row);
            }
          );
        }
      }

      return ret;
    }) as typeof Client.prototype.query);

  const startedAt = performance.now();
  try {
    const result = await run();
    const elapsedMs = performance.now() - startedAt;
    const dataStatements = allStatements.filter((stmt) =>
      /^\s*(WITH\b|SELECT\b|INSERT\b|UPDATE\b|DELETE\b)/i.test(stmt.sql)
    );
    const totalRowsTransferred = dataStatements.reduce((sum, s) => sum + s.rowCount, 0);
    return { result, allStatements, dataStatements, totalRowsTransferred, elapsedMs };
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

describe('SubEventService.getRsvpSummary (PostgreSQL CTE vs Prisma fallback integration)', () => {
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

  it('returns identical empty summary for both $queryRaw and fallback paths when no records exist', async () => {
    const [rawSummary, fallbackSummary] = await Promise.all([
      service.getRsvpSummary(),
      fallbackService.getRsvpSummary(),
    ]);

    const expected: RsvpSummaryResponse = {
      global: {
        totalInvitations: 0,
        attendingHouseholds: 0,
        declinedHouseholds: 0,
        pendingHouseholds: 0,
        attendingHeadcount: 0,
        attendingPlusOnes: 0,
        declinedHeadcount: 0,
        pendingHeadcount: 0,
        dietary: {
          totalWithRestrictions: 0,
          glutenFree: 0,
          vegetarian: 0,
          vegan: 0,
          dairyFree: 0,
          nutFree: 0,
          halal: 0,
          kosher: 0,
          other: 0,
          kids: 0,
        },
        mealTotals: [],
        questionBreakdowns: [],
      },
      subEvents: [],
    };

    expect(rawSummary).toEqual(expected);
    expect(fallbackSummary).toEqual(expected);
  });

  it('matches Prisma fallback path identically across relational, legacy extraFields, kids meals, dietary notes, custom choice/text questions (>50 cap), declined, sample, and address-collection fixtures', async () => {
    const [rehearsal, ceremony] = await Promise.all([
      prismaClient.subEvent.create({
        data: {
          title: 'Rehearsal Dinner',
          isPrivate: true,
          startTime: new Date('2027-06-11T18:00:00Z'),
          mealOptions: [
            { id: 'm-rib', label: 'Short Rib', dietaryTags: ['gluten-free'] },
            { id: 'm-vegan', label: 'Wild Mushroom Risotto', dietaryTags: ['vegan', 'vegetarian'] },
            { id: 'm-kids', label: 'Kids Pasta', dietaryTags: ['kids'] },
          ],
          customQuestions: [
            {
              id: 'q-shuttle',
              prompt: 'Need shuttle?',
              type: 'choice',
              required: false,
              options: ['Yes', 'No'],
            },
            {
              id: 'q-song',
              prompt: 'Song request',
              type: 'text',
              required: false,
              options: [],
            },
          ],
        },
      }),
      prismaClient.subEvent.create({
        data: {
          title: 'Ceremony & Reception',
          isPrivate: false,
          startTime: new Date('2027-06-12T16:00:00Z'),
          mealOptions: [
            { id: 'm-salmon', label: 'Herb Salmon', dietaryTags: ['dairy-free'] },
            { id: 'm-halal', label: 'Lamb Tagine', dietaryTags: ['halal'] },
            { id: 'm-kids-c', label: 'Kids Tenders', dietaryTags: ['kids'] },
          ],
          customQuestions: [
            {
              id: 'q-note',
              prompt: 'Special note',
              type: 'text',
              required: false,
              options: [],
            },
          ],
        },
      }),
    ]);

    // 1. Relational household attending both events (with CHILD role, vegan + vegetarian mutual exclusivity, ad-hoc meal option, custom answers)
    const invRel = await prismaClient.invitationCode.create({
      data: {
        code: 'REL-01',
        guestName: 'Alice Relational',
        used: true,
        plusOneAllocations: 2,
        members: {
          create: [
            { fullName: 'Alice Relational', role: 'PRIMARY', displayOrder: 0, dietaryNotes: 'Peanut allergy' },
            { fullName: 'Bob Relational', role: 'COMPANION', displayOrder: 1 },
            { fullName: 'Charlie Relational', role: 'CHILD', displayOrder: 2 },
          ],
        },
      },
      include: { members: { orderBy: { displayOrder: 'asc' } } },
    });
    await prismaClient.subEventAccess.create({
      data: { subEventId: rehearsal.id, invitationCodeId: invRel.id },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: rehearsal.id,
        invitationCodeId: invRel.id,
        status: 'attending',
        dietaryNotes: 'No shellfish',
        customAnswers: { 'q-shuttle': 'Yes', 'q-song': 'September', 'q-adhoc': 'Table near exit' },
        memberRsvps: {
          create: [
            {
              householdMemberId: invRel.members[0].id,
              status: 'attending',
              mealOptionId: 'm-vegan',
              dietaryNotes: 'Strictly vegan',
            },
            {
              householdMemberId: invRel.members[1].id,
              status: 'attending',
              mealOptionId: 'm-adhoc-chef',
            },
            {
              householdMemberId: invRel.members[2].id,
              status: 'attending',
              mealOptionId: 'm-kids',
            },
          ],
        },
      },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: invRel.id,
        status: 'attending',
        memberRsvps: {
          create: [
            { householdMemberId: invRel.members[0].id, status: 'attending', mealOptionId: 'm-salmon' },
            { householdMemberId: invRel.members[1].id, status: 'attending', mealOptionId: 'm-halal' },
            { householdMemberId: invRel.members[2].id, status: 'declined' },
          ],
        },
      },
    });

    // 2. Legacy SubEventRsvp without memberRsvps (2 kids meals, kosher + lactose notes, ad-hoc choice option)
    const invLegacy = await prismaClient.invitationCode.create({
      data: {
        code: 'LEG-01',
        guestName: 'Dave Legacy',
        used: true,
        plusOneAllocations: 2,
        dietaryNotes: 'Kosher, lactose intolerant',
      },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: rehearsal.id,
        invitationCodeId: invLegacy.id,
        status: 'attending',
        plusOneCount: 2,
        mealSelections: ['m-rib', 'm-kids', 'm-kids'],
        customAnswers: { 'q-shuttle': 'Maybe later', 'q-song': 'Dancing Queen' },
      },
    });

    // 3. Legacy SubEventRsvp with kids-only note (should count kids=1 via hasKidsSignal, NOT totalWithRestrictions)
    const invKidsOnly = await prismaClient.invitationCode.create({
      data: {
        code: 'KIDS-ONLY',
        guestName: 'Erin KidsOnly',
        used: true,
        dietaryNotes: 'Kids meal',
      },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: invKidsOnly.id,
        status: 'attending',
        plusOneCount: 0,
        mealSelections: [],
      },
    });

    // 4. Declined relational household (must be excluded from global & per-sub-event dietary & custom answers)
    const invDeclined = await prismaClient.invitationCode.create({
      data: {
        code: 'DEC-01',
        guestName: 'Frank Declined',
        used: true,
        plusOneAllocations: 1,
        dietaryNotes: 'Gluten-free, Vegan',
        partyTags: ['kids'],
        members: {
          create: [
            { fullName: 'Frank Declined', role: 'PRIMARY', displayOrder: 0, dietaryNotes: 'Halal' },
            { fullName: 'Gina Declined', role: 'CHILD', displayOrder: 1 },
          ],
        },
      },
      include: { members: true },
    });
    await prismaClient.subEventAccess.create({
      data: { subEventId: rehearsal.id, invitationCodeId: invDeclined.id },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: rehearsal.id,
        invitationCodeId: invDeclined.id,
        status: 'declined',
        dietaryNotes: 'Nut allergy',
        customAnswers: { 'q-shuttle': 'Yes', 'q-song': 'Should be ignored' },
        memberRsvps: {
          create: invDeclined.members.map((m) => ({
            householdMemberId: m.id,
            status: 'declined',
            mealOptionId: 'm-kids',
          })),
        },
      },
    });

    // 5. No SubEventRsvp: extraFields attendance + dietaryTags + pending invitation
    await prismaClient.invitationCode.create({
      data: {
        code: 'EF-01',
        guestName: 'Hannah Extra',
        used: false,
        extraFields: {
          attendanceStatus: 'attending',
          plusOneNames: ['Ian Extra', '  '],
          dietaryTags: ['vegetarian', 'pescatarian'],
        },
      },
    });
    await prismaClient.invitationCode.create({
      data: {
        code: 'PEND-01',
        guestName: 'Jack Pending',
        used: false,
        plusOneAllocations: 1,
      },
    });

    // 6. Excluded sample household with child rows across all child tables
    const invSample = await prismaClient.invitationCode.create({
      data: {
        code: 'SAMPLE-01',
        guestName: 'Sample Household',
        used: true,
        isSample: true,
        dietaryNotes: 'Vegan, Peanut allergy',
        partyTags: ['kids'],
        members: {
          create: [
            { fullName: 'Sample Primary', role: 'PRIMARY', displayOrder: 0, dietaryNotes: 'Gluten-free' },
            { fullName: 'Sample Child', role: 'CHILD', displayOrder: 1 },
          ],
        },
      },
      include: { members: true },
    });
    await prismaClient.subEventAccess.create({
      data: { subEventId: rehearsal.id, invitationCodeId: invSample.id },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: rehearsal.id,
        invitationCodeId: invSample.id,
        status: 'attending',
        customAnswers: { 'q-shuttle': 'Yes', 'q-song': 'SAMPLE_SONG_LEAK' },
        memberRsvps: {
          create: invSample.members.map((m) => ({
            householdMemberId: m.id,
            status: 'attending',
            mealOptionId: 'm-rib',
          })),
        },
      },
    });

    // 7. Excluded address-collection household with RSVP
    const invAddress = await prismaClient.invitationCode.create({
      data: {
        code: 'ADDR-01',
        guestName: 'Address Only',
        used: true,
        partyTags: ['VIP', ' Address-Collection '],
        dietaryNotes: 'Kosher',
      },
    });
    await prismaClient.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: invAddress.id,
        status: 'attending',
        mealSelections: ['m-salmon'],
        customAnswers: { 'q-note': 'ADDRESS_LEAK' },
      },
    });

    // 8. 55 text responses on ceremony q-note to verify the 50-entry cap while totalResponses === 55
    const bulkInvites = Array.from({ length: 55 }, (_, i) => ({
      id: `text-cap-inv-${String(i).padStart(3, '0')}`,
      code: `TCAP-${String(i).padStart(3, '0')}`,
      guestName: `Text Guest ${i}`,
      used: true,
      isSample: false,
    }));
    await prismaClient.invitationCode.createMany({ data: bulkInvites });
    const baseTime = new Date('2027-01-01T00:00:00Z').getTime();
    await prismaClient.subEventRsvp.createMany({
      data: bulkInvites.map((inv, i) => ({
        id: `text-cap-rsvp-${String(i).padStart(3, '0')}`,
        subEventId: ceremony.id,
        invitationCodeId: inv.id,
        status: 'attending',
        customAnswers: { 'q-note': `Note #${i}` },
        createdAt: new Date(baseTime + i * 1000),
      })),
    });

    const [rawSummary, fallbackSummary] = await Promise.all([
      service.getRsvpSummary(),
      fallbackService.getRsvpSummary(),
    ]);

    expect(rawSummary).toEqual(fallbackSummary);

    // Spot-check key invariants
    // Vegan + Vegetarian mutual exclusivity: Alice has vegan + vegetarian tags -> vegan=1, vegetarian=0; Hannah has vegetarian -> vegetarian=1
    expect(rawSummary.global.dietary.vegan).toBe(1);
    expect(rawSummary.global.dietary.vegetarian).toBe(1);
    expect(rawSummary.global.dietary.halal).toBe(1);
    expect(rawSummary.global.dietary.kosher).toBe(1);
    // Kids: Alice (1 child on rehearsal), Dave (2 kids meals), Erin (1 via hasKidsSignal) = 4
    expect(rawSummary.global.dietary.kids).toBe(4);

    // Verify 50-entry text cap on ceremony q-note
    const ceremonySummary = rawSummary.subEvents.find((se) => se.subEventId === ceremony.id);
    const noteBreakdown = ceremonySummary?.questionBreakdowns.find((q) => q.questionId === 'q-note');
    expect(noteBreakdown?.totalResponses).toBe(55);
    expect(noteBreakdown?.textResponses).toHaveLength(50);
    expect(noteBreakdown?.textResponses[0]?.answer).toBe('Note #0');
    expect(noteBreakdown?.textResponses[49]?.answer).toBe('Note #49');
  });

  it('matches Prisma fallback path for legacy extraFields.mealSelections fallback when no SubEventRsvp meal totals exist', async () => {
    await prismaClient.invitationCode.createMany({
      data: [
        {
          id: 'legacy-meal-1',
          code: 'LMEAL-1',
          guestName: 'Legacy Diner 1',
          used: true,
          extraFields: {
            attendanceStatus: 'attending',
            mealSelections: [
              {
                subEventId: 'se-legacy',
                subEventTitle: 'Gala Dinner',
                selections: [
                  { optionId: 'opt-beef', label: 'Beef Wellington', dietaryTags: ['gluten-free'] },
                  { optionId: 'opt-kids', label: 'Kids Mac', dietaryTags: ['kids'] },
                ],
              },
            ],
          },
        },
        {
          id: 'legacy-meal-2',
          code: 'LMEAL-2',
          guestName: 'Legacy Diner 2',
          used: true,
          extraFields: {
            attendanceStatus: 'attending',
            mealSelections: [
              {
                subEventId: 'se-legacy',
                subEventTitle: 'Gala Dinner',
                selections: [
                  { optionId: 'opt-beef', label: 'Beef Wellington', dietaryTags: ['gluten-free'] },
                ],
              },
            ],
          },
        },
        {
          id: 'legacy-meal-declined',
          code: 'LMEAL-DEC',
          guestName: 'Legacy Declined',
          used: true,
          extraFields: {
            attendanceStatus: 'declined',
            mealSelections: [
              {
                subEventId: 'se-legacy',
                subEventTitle: 'Gala Dinner',
                selections: [{ optionId: 'opt-beef', label: 'Beef Wellington', dietaryTags: [] }],
              },
            ],
          },
        },
      ],
    });

    const [rawSummary, fallbackSummary] = await Promise.all([
      service.getRsvpSummary(),
      fallbackService.getRsvpSummary(),
    ]);

    expect(rawSummary).toEqual(fallbackSummary);
    expect(rawSummary.global.mealTotals).toEqual([
      {
        subEventId: 'se-legacy',
        subEventTitle: 'Gala Dinner',
        optionId: 'opt-beef',
        label: 'Beef Wellington',
        dietaryTags: ['gluten-free'],
        count: 2,
      },
      {
        subEventId: 'se-legacy',
        subEventTitle: 'Gala Dinner',
        optionId: 'opt-kids',
        label: 'Kids Mac',
        dietaryTags: ['kids'],
        count: 1,
      },
    ]);
    expect(rawSummary.global.dietary.kids).toBe(1);
  });

  it('executes bounded aggregate SQL queries with dramatic row-transfer reduction and zero sample rows leaked over the wire', async () => {
    const subEvents = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        prismaClient.subEvent.create({
          data: {
            title: `Event ${idx + 1}`,
            isPrivate: idx % 2 === 0,
            mealOptions: [
              { id: `m-a-${idx}`, label: `Entree A ${idx}`, dietaryTags: ['gluten-free'] },
              { id: `m-b-${idx}`, label: `Entree B ${idx}`, dietaryTags: ['vegan'] },
            ],
            customQuestions: [
              {
                id: `q-c-${idx}`,
                prompt: `Choice ${idx}`,
                type: 'choice',
                options: ['Yes', 'No'],
              },
            ],
          },
        })
      )
    );

    // 150 real households + 50 sample households
    const realInvites = Array.from({ length: 150 }, (_, i) => ({
      id: `wire-real-${i}`,
      code: `WREAL-${String(i).padStart(4, '0')}`,
      guestName: `Real Guest ${i}`,
      used: i % 3 !== 2,
      plusOneAllocations: i % 3,
      partyTags: i % 30 === 0 ? ['address-collection'] : ['family'],
      isSample: false,
    }));
    const sampleInvites = Array.from({ length: 50 }, (_, i) => ({
      id: `wire-sample-${i}`,
      code: `WSAMP-${String(i).padStart(4, '0')}`,
      guestName: `SAMPLE_SENTINEL_GUEST_${i}`,
      used: true,
      plusOneAllocations: 2,
      dietaryNotes: 'SAMPLE_SENTINEL_DIETARY',
      isSample: true,
    }));
    await prismaClient.invitationCode.createMany({ data: [...realInvites, ...sampleInvites] });

    const rsvpData: Array<{
      subEventId: string;
      invitationCodeId: string;
      status: string;
      plusOneCount: number;
      mealSelections: string[];
      customAnswers: Record<string, string>;
    }> = [];
    for (const se of subEvents) {
      for (let i = 0; i < 120; i++) {
        rsvpData.push({
          subEventId: se.id,
          invitationCodeId: `wire-real-${i}`,
          status: i % 4 === 0 ? 'declined' : 'attending',
          plusOneCount: i % 2,
          mealSelections: [`m-a-${subEvents.indexOf(se)}`],
          customAnswers: { [`q-c-${subEvents.indexOf(se)}`]: i % 2 === 0 ? 'Yes' : 'No' },
        });
      }
      for (let i = 0; i < 50; i++) {
        rsvpData.push({
          subEventId: se.id,
          invitationCodeId: `wire-sample-${i}`,
          status: 'attending',
          plusOneCount: 1,
          mealSelections: [`m-b-${subEvents.indexOf(se)}`],
          customAnswers: { [`q-c-${subEvents.indexOf(se)}`]: 'SAMPLE_SENTINEL_ANSWER' },
        });
      }
    }
    await prismaClient.subEventRsvp.createMany({ data: rsvpData });

    const rawCapture = await captureWireStatements(() => service.getRsvpSummary());
    const fallbackCapture = await captureWireStatements(() => fallbackService.getRsvpSummary());

    expect(rawCapture.result).toEqual(fallbackCapture.result);

    // Bounded aggregate queries (4 CTE queries; legacy fallback skipped because meal totals exist)
    expect(rawCapture.dataStatements.length).toBe(4);
    for (const stmt of rawCapture.dataStatements) {
      expect(stmt.sql).toMatch(/^\s*WITH\b/i);
    }

    // Total rows transferred by CTE path is tiny (1 global + 5 sub-events + 5 meal rows + 10 choice rows = 21)
    // vs hundreds of hydrated rows in fallback path
    expect(rawCapture.totalRowsTransferred).toBeLessThan(50);
    expect(fallbackCapture.totalRowsTransferred).toBeGreaterThan(rawCapture.totalRowsTransferred * 5);

    // Verify ZERO sample sentinel values appeared in any wire row of either the CTE or hardened fallback path
    const rawSerialized = JSON.stringify(rawCapture.dataStatements.map((s) => s.rows));
    const fallbackSerialized = JSON.stringify(fallbackCapture.dataStatements.map((s) => s.rows));
    expect(rawSerialized).not.toContain('SAMPLE_SENTINEL');
    expect(fallbackSerialized).not.toContain('SAMPLE_SENTINEL');
  });

  it('counts stale parent SubEventRsvp.status=attending with all declined memberRsvps as declined in both CTE and fallback paths while preserving legacy member_rsvp_total=0', async () => {
    const ceremony = await prismaClient.subEvent.create({
      data: {
        title: 'Ceremony',
        isPrivate: false,
        mealOptions: [{ id: 'm-beef', label: 'Braised Beef' }],
      },
    });

    const staleInvite = await prismaClient.invitationCode.create({
      data: {
        code: 'SUM-STALE',
        guestName: 'Stale Guest',
        used: true,
        plusOneAllocations: 0,
        members: {
          create: [{ fullName: 'Stale Guest', role: 'PRIMARY', displayOrder: 0 }],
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
          create: [{ householdMemberId: staleInvite.members[0].id, status: 'declined' }],
        },
      },
    });

    const legacyInvite = await prismaClient.invitationCode.create({
      data: {
        code: 'SUM-LEGACY',
        guestName: 'Legacy Guest',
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
        mealSelections: ['m-beef'],
      },
    });

    const [rawSummary, fallbackSummary] = await Promise.all([
      service.getRsvpSummary(),
      fallbackService.getRsvpSummary(),
    ]);

    expect(rawSummary).toEqual(fallbackSummary);
    expect(rawSummary.global.totalInvitations).toBe(2);
    expect(rawSummary.global.attendingHouseholds).toBe(1);
    expect(rawSummary.global.declinedHouseholds).toBe(1);
    expect(rawSummary.global.pendingHouseholds).toBe(0);
    expect(rawSummary.global.attendingHeadcount).toBe(2);
    expect(rawSummary.global.declinedHeadcount).toBe(1);
    expect(rawSummary.subEvents[0].attendingCount).toBe(1);
    expect(rawSummary.subEvents[0].declinedCount).toBe(1);
  });
});
