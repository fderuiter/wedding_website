/** @jest-environment node */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { env } from '@/env';
import { buildPostgresRuntimeConfig } from '@/lib/postgresPool';
import { SubEventService } from '../service';

describe('SubEventService.getAccessMatrix PostgreSQL wire-level integration', () => {
  let pool: Pool;
  let testPrisma: PrismaClient;

  beforeAll(() => {
    const { poolConfig, adapterOptions } = buildPostgresRuntimeConfig(env.DATABASE_URL);
    pool = new Pool(poolConfig);
    const adapter = new PrismaPg(pool, adapterOptions);
    testPrisma = new PrismaClient({ adapter });
  });

  afterAll(async () => {
    await testPrisma.$disconnect();
    await pool.end();
  });

  beforeEach(async () => {
    await testPrisma.$transaction([
      testPrisma.subEventRsvp.deleteMany(),
      testPrisma.subEventAccess.deleteMany(),
      testPrisma.subEvent.deleteMany(),
      testPrisma.broadcastRecipient.deleteMany(),
      testPrisma.contributor.deleteMany(),
      testPrisma.invitationCode.deleteMany(),
    ]);
  });

  it('executes at most 3 wire-level SELECT statements on pg.Pool, aggregates distinct filters in SQL, and matches fallback output', async () => {
    const welcomeEvent = await testPrisma.subEvent.create({
      data: {
        id: 'se-1-welcome',
        title: 'Welcome Reception',
        description: 'Cocktails on the terrace',
        startTime: new Date('2026-09-18T17:30:00.000Z'),
        endTime: new Date('2026-09-18T20:00:00.000Z'),
        locationName: 'Sunset Terrace',
        location: '100 Ocean View',
        category: 'Social',
        isPrivate: true,
        mealOptions: [
          { id: 'm-fish', label: 'Grilled Sea Bass', description: '', dietaryTags: ['gluten-free'] },
        ],
        customQuestions: [
          { id: 'q-shuttle', prompt: 'Need shuttle?', type: 'choice', required: false, options: ['Yes', 'No'] },
        ],
      },
    });

    const ceremonyEvent = await testPrisma.subEvent.create({
      data: {
        id: 'se-2-ceremony',
        title: 'Main Ceremony',
        description: 'Garden ceremony',
        startTime: new Date('2026-09-19T15:00:00.000Z'),
        endTime: new Date('2026-09-19T16:00:00.000Z'),
        locationName: 'Rose Garden',
        location: '100 Ocean View',
        category: 'Ceremony',
        isPrivate: false,
      },
    });

    const brunchEvent = await testPrisma.subEvent.create({
      data: {
        id: 'se-3-brunch',
        title: 'Farewell Brunch',
        description: 'Sunday morning brunch',
        startTime: null,
        endTime: null,
        locationName: 'Atrium',
        location: '100 Ocean View',
        category: 'Dining',
        isPrivate: true,
      },
    });

    const guestRows = Array.from({ length: 130 }, (_, idx) => {
      const num = String(idx + 1).padStart(3, '0');
      const group = idx % 3 === 0 ? 'Bridal Party' : idx % 3 === 1 ? 'Family' : null;
      const household = idx % 4 === 0 ? 'Smith Household' : idx % 4 === 1 ? 'Patel Household' : '';
      const tags =
        idx % 2 === 0
          ? ['VIP', ' Out of Town ']
          : idx % 5 === 0
            ? ['College Friends']
            : [];

      return {
        id: `inv-${num}`,
        code: `CODE${num}`,
        guestName: `Guest ${num}`,
        householdName: household || null,
        partyGroup: group,
        partyTags: tags,
      };
    });

    await testPrisma.invitationCode.createMany({ data: guestRows });

    // Grant Welcome Reception to 115 guests (>100 cross-page requirement) and Brunch to every 5th guest
    const accessRows = guestRows.flatMap((guest, idx) => {
      const grants: Array<{ id: string; subEventId: string; invitationCodeId: string }> = [];
      if (idx < 115) {
        grants.push({
          id: `acc-welcome-${String(idx + 1).padStart(3, '0')}`,
          subEventId: welcomeEvent.id,
          invitationCodeId: guest.id,
        });
      }
      if (idx % 5 === 0) {
        grants.push({
          id: `acc-brunch-${String(idx + 1).padStart(3, '0')}`,
          subEventId: brunchEvent.id,
          invitationCodeId: guest.id,
        });
      }
      return grants;
    });

    await testPrisma.subEventAccess.createMany({ data: accessRows });

    // Seed RSVPs across 60 guests (spanning pages 1..3) so we verify getAccessMatrix only reads page 1 RSVPs
    const rsvpRows = guestRows.slice(0, 60).map((guest, idx) => ({
      id: `rsvp-welcome-${String(idx + 1).padStart(3, '0')}`,
      subEventId: welcomeEvent.id,
      invitationCodeId: guest.id,
      status: idx % 4 === 0 ? 'declined' : 'attending',
      plusOneCount: idx % 4 === 0 ? 0 : 1,
      plusOneNames: idx % 4 === 0 ? [] : [`Companion ${idx + 1}`],
      mealSelections: idx % 4 === 0 ? [] : ['m-fish', 'm-fish'],
      customAnswers: idx % 4 === 0 ? {} : { 'q-shuttle': 'Yes' },
      dietaryNotes: idx === 0 ? 'Gluten allergy' : null,
    }));
    await testPrisma.subEventRsvp.createMany({ data: rsvpRows });

    // Warm up connection pool before recording wire-level SELECT statements
    await testPrisma.$queryRaw`SELECT 1`;

    const recordedSelects: Array<{ sql: string; values: unknown[]; rowCount: number }> = [];
    const originalPoolQuery = pool.query.bind(pool);

    const querySpy = jest
      .spyOn(pool, 'query')
      .mockImplementation(((...args: unknown[]) => {
        const firstArg = args[0] as string | { text?: string; values?: unknown[] } | undefined;
        const sqlText =
          typeof firstArg === 'string'
            ? firstArg
            : firstArg && typeof firstArg === 'object' && typeof firstArg.text === 'string'
              ? firstArg.text
              : '';
        const sqlValues =
          firstArg && typeof firstArg === 'object' && Array.isArray(firstArg.values)
            ? firstArg.values
            : Array.isArray(args[1])
              ? (args[1] as unknown[])
              : [];

        const result = (originalPoolQuery as (...a: unknown[]) => unknown)(...args);

        if (/^\s*(WITH\b|SELECT\b)/i.test(sqlText) && result && typeof (result as Promise<unknown>).then === 'function') {
          return (result as Promise<{ rows?: unknown[] }>).then((res) => {
            recordedSelects.push({
              sql: sqlText,
              values: sqlValues,
              rowCount: Array.isArray(res?.rows) ? res.rows.length : 0,
            });
            return res;
          });
        }

        return result;
      }) as typeof pool.query);

    const rawService = new SubEventService(testPrisma);
    let rawMatrix: Awaited<ReturnType<SubEventService['getAccessMatrix']>>;
    try {
      rawMatrix = await rawService.getAccessMatrix({ page: 1, limit: 25 });
    } finally {
      querySpy.mockRestore();
    }

    // Acceptance Criterion 1: at most 3 wire-level SELECT statements on PostgreSQL pg.Pool
    expect(recordedSelects.length).toBeLessThanOrEqual(3);
    expect(recordedSelects).toHaveLength(3);

    // Filter + scoped page grant/RSVP query returns 1 aggregated row and scopes SubEventAccess & SubEventRsvp to the 25 page IDs
    const metadataWireQuery = recordedSelects.find((q) => q.sql.includes('code_filters'));
    expect(metadataWireQuery).toBeDefined();
    expect(metadataWireQuery?.rowCount).toBe(1);
    expect(metadataWireQuery?.sql).toContain('page_code_grants');
    expect(metadataWireQuery?.sql).not.toContain('sub_event_grants');
    expect(metadataWireQuery?.sql).toMatch(/sa\."invitationCodeId"\s+IN\s*\(/);
    expect(metadataWireQuery?.sql).toMatch(/sr\."invitationCodeId"\s+IN\s*\(/);
    expect(metadataWireQuery?.values).not.toContain('inv-026');
    expect(metadataWireQuery?.values).not.toContain('inv-115');

    // Default matrix response omits wedding-wide allowedInvitationCodeIds on subEvents
    const welcomeDefault = rawMatrix.subEvents.find((e) => e.id === welcomeEvent.id);
    const ceremonyDefault = rawMatrix.subEvents.find((e) => e.id === ceremonyEvent.id);
    const brunchDefault = rawMatrix.subEvents.find((e) => e.id === brunchEvent.id);
    expect(welcomeDefault).toBeDefined();
    expect(welcomeDefault).not.toHaveProperty('allowedInvitationCodeIds');
    expect(ceremonyDefault).not.toHaveProperty('allowedInvitationCodeIds');
    expect(brunchDefault).not.toHaveProperty('allowedInvitationCodeIds');

    // Page-level allowedSubEventIds and normalized optionId / questionId cell references are populated
    const guest002 = rawMatrix.invitationCodes.find((c) => c.id === 'inv-002');
    expect(guest002?.allowedSubEventIds).toEqual([welcomeEvent.id]);
    expect(guest002?.eventRsvps?.[welcomeEvent.id]).toEqual({
      status: 'attending',
      plusOneCount: 1,
      plusOneNames: ['Companion 2'],
      dietaryNotes: null,
      meals: [
        { attendee: 'Guest 002', optionId: 'm-fish' },
        { attendee: 'Companion 2', optionId: 'm-fish' },
      ],
      answers: [{ questionId: 'q-shuttle', answer: 'Yes' }],
    });

    // Distinct filter options sorted cleanly
    expect(rawMatrix.filterOptions).toEqual({
      partyTags: ['College Friends', 'Out of Town', 'VIP'],
      partyGroups: ['Bridal Party', 'Family'],
      householdNames: ['Patel Household', 'Smith Household'],
    });

    // Opt-in includeGrants: true preserves uncapped allowedInvitationCodeIds across >100 guests while still scoping RSVPs
    const rawMatrixWithGrants = await rawService.getAccessMatrix({
      page: 1,
      limit: 25,
      includeGrants: true,
    });
    const welcomeOut = rawMatrixWithGrants.subEvents.find((e) => e.id === welcomeEvent.id);
    const ceremonyOut = rawMatrixWithGrants.subEvents.find((e) => e.id === ceremonyEvent.id);
    const brunchOut = rawMatrixWithGrants.subEvents.find((e) => e.id === brunchEvent.id);
    expect(welcomeOut?.allowedInvitationCodeIds).toHaveLength(115);
    expect(welcomeOut?.allowedInvitationCodeIds).toContain('inv-115');
    expect(ceremonyOut?.allowedInvitationCodeIds).toEqual([]);
    expect(brunchOut?.allowedInvitationCodeIds).toHaveLength(26);

    // Exact output parity between $queryRaw path and Prisma fallback path (both default and includeGrants)
    const fallbackClientWithoutQueryRaw = {
      subEvent: testPrisma.subEvent,
      invitationCode: testPrisma.invitationCode,
    };
    const fallbackService = new SubEventService(fallbackClientWithoutQueryRaw);

    const fallbackMatrix = await fallbackService.getAccessMatrix({ page: 1, limit: 25 });
    expect(rawMatrix).toEqual(fallbackMatrix);

    const fallbackMatrixWithGrants = await fallbackService.getAccessMatrix({
      page: 1,
      limit: 25,
      includeGrants: true,
    });
    expect(rawMatrixWithGrants).toEqual(fallbackMatrixWithGrants);

    // Filtered + paginated query parity as well
    const filteredParams = {
      page: 1,
      limit: 10,
      search: 'Guest 01',
      partyTag: 'VIP',
      partyGroup: 'Bridal Party',
    };
    const [rawFiltered, fallbackFiltered] = await Promise.all([
      rawService.getAccessMatrix(filteredParams),
      fallbackService.getAccessMatrix(filteredParams),
    ]);
    expect(rawFiltered).toEqual(fallbackFiltered);

    // Lightweight getGrantCatalog skips InvitationCode and SubEventRsvp queries and matches fallback
    const grantSelects: string[] = [];
    const grantSpy = jest
      .spyOn(pool, 'query')
      .mockImplementation(((...args: unknown[]) => {
        const firstArg = args[0] as string | { text?: string } | undefined;
        const sqlText =
          typeof firstArg === 'string'
            ? firstArg
            : firstArg && typeof firstArg === 'object' && typeof firstArg.text === 'string'
              ? firstArg.text
              : '';
        if (/^\s*(WITH\b|SELECT\b)/i.test(sqlText)) {
          grantSelects.push(sqlText);
        }
        return (originalPoolQuery as (...a: unknown[]) => unknown)(...args);
      }) as typeof pool.query);

    let rawCatalog: Awaited<ReturnType<SubEventService['getGrantCatalog']>>;
    try {
      rawCatalog = await rawService.getGrantCatalog();
    } finally {
      grantSpy.mockRestore();
    }

    expect(grantSelects).toHaveLength(1);
    expect(grantSelects[0]).not.toContain('"InvitationCode"');
    expect(grantSelects[0]).not.toContain('"SubEventRsvp"');
    expect(rawCatalog.accessMatrix['inv-115']).toEqual([welcomeEvent.id]);
    const fallbackCatalog = await fallbackService.getGrantCatalog();
    expect(rawCatalog).toEqual(fallbackCatalog);

    // Verify PostgreSQL planner uses B-tree index scans on invitationCodeId for SubEventAccess and SubEventRsvp
    const client = await pool.connect();
    try {
      await client.query('ANALYZE "SubEventAccess"');
      await client.query('ANALYZE "SubEventRsvp"');
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');

      const accessExplain = await client.query(
        'EXPLAIN (FORMAT JSON) SELECT "id", "subEventId", "invitationCodeId" FROM "SubEventAccess" WHERE "invitationCodeId" IN ($1, $2, $3)',
        ['inv-001', 'inv-002', 'inv-003']
      );
      const rsvpExplain = await client.query(
        'EXPLAIN (FORMAT JSON) SELECT "id", "subEventId", "status" FROM "SubEventRsvp" WHERE "invitationCodeId" IN ($1, $2, $3)',
        ['inv-001', 'inv-002', 'inv-003']
      );

      const accessPlanText = JSON.stringify(accessExplain.rows);
      const rsvpPlanText = JSON.stringify(rsvpExplain.rows);

      expect(accessPlanText).toContain('SubEventAccess_invitationCodeId_idx');
      expect(accessPlanText).toContain('Index Cond');
      expect(accessPlanText).not.toContain('"Node Type":"Seq Scan"');
      expect(rsvpPlanText).toContain('SubEventRsvp_invitationCodeId_idx');
      expect(rsvpPlanText).toContain('Index Cond');
      expect(rsvpPlanText).not.toContain('"Node Type":"Seq Scan"');

      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});
