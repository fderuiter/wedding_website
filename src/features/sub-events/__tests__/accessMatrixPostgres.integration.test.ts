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
        attireRules: 'Cocktail Attire',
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

    // Seed RSVPs across all 130 guests (both on-page and off-page)
    const rsvpRows = guestRows.map((guest, idx) => ({
      id: `rsvp-welcome-${String(idx + 1).padStart(3, '0')}`,
      subEventId: welcomeEvent.id,
      invitationCodeId: guest.id,
      status: idx % 3 === 0 ? 'attending' : idx % 3 === 1 ? 'declined' : 'pending',
      plusOneCount: idx % 3 === 0 ? 1 : 0,
      plusOneNames: idx % 3 === 0 ? [`PlusOne ${idx + 1}`] : [],
      mealSelections: idx % 3 === 0 ? ['m-fish'] : [],
      customAnswers: idx % 3 === 0 ? { 'q-shuttle': 'Yes' } : {},
      dietaryNotes: idx % 3 === 0 ? 'No shellfish' : null,
    }));
    await testPrisma.subEventRsvp.createMany({ data: rsvpRows });

    // Warm up connection pool before recording wire-level SELECT statements
    await testPrisma.$queryRaw`SELECT 1`;

    const recordedSelects: Array<{
      sql: string;
      rowCount: number;
      rows: unknown[];
      fields: Array<{ name: string }>;
    }> = [];
    const originalPoolQuery = pool.query.bind(pool);

    const querySpy = jest
      .spyOn(pool, 'query')
      .mockImplementation(((...args: unknown[]) => {
        const firstArg = args[0] as string | { text?: string } | undefined;
        const sqlText =
          typeof firstArg === 'string'
            ? firstArg
            : firstArg && typeof firstArg === 'object' && typeof firstArg.text === 'string'
              ? firstArg.text
              : '';

        const result = (originalPoolQuery as (...a: unknown[]) => unknown)(...args);

        if (/^\s*(WITH\b|SELECT\b)/i.test(sqlText) && result && typeof (result as Promise<unknown>).then === 'function') {
          return (result as Promise<{ rows?: unknown[]; fields?: Array<{ name: string }> }>).then((res) => {
            recordedSelects.push({
              sql: sqlText,
              rowCount: Array.isArray(res?.rows) ? res.rows.length : 0,
              rows: Array.isArray(res?.rows) ? res.rows : [],
              fields: Array.isArray(res?.fields) ? res.fields : [],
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

    // Filter aggregation query returns 1 aggregated row over the wire and scopes RSVPs to the 25 page guests
    const metadataWireQuery = recordedSelects.find((q) => q.sql.includes('code_filters'));
    expect(metadataWireQuery).toBeDefined();
    expect(metadataWireQuery?.rowCount).toBe(1);
    expect(metadataWireQuery?.sql).toContain('sr."invitationCodeId" = ANY(');

    const wireMetaRow = metadataWireQuery?.rows[0];
    const rsvpFieldIdx = (metadataWireQuery?.fields ?? []).findIndex(
      (f) => f.name === 'rsvpsByInvitationCodeId'
    );
    const rawWireRsvps = Array.isArray(wireMetaRow)
      ? rsvpFieldIdx >= 0
        ? wireMetaRow[rsvpFieldIdx]
        : undefined
      : (wireMetaRow as { rsvpsByInvitationCodeId?: unknown } | undefined)?.rsvpsByInvitationCodeId;
    const parsedWireRsvps =
      typeof rawWireRsvps === 'string'
        ? (JSON.parse(rawWireRsvps) as Record<string, unknown>)
        : ((rawWireRsvps ?? {}) as Record<string, unknown>);
    const wireRsvpKeys = Object.keys(parsedWireRsvps);
    expect(wireRsvpKeys).toHaveLength(25);
    expect(wireRsvpKeys).toContain('inv-001');
    expect(wireRsvpKeys).toContain('inv-025');
    expect(wireRsvpKeys).not.toContain('inv-026');
    expect(wireRsvpKeys).not.toContain('inv-130');

    // Uncapped allowedInvitationCodeIds preserved across >100 guests when includeAllAllowedIds is omitted
    const welcomeOut = rawMatrix.subEvents?.find((e) => e.id === welcomeEvent.id);
    const ceremonyOut = rawMatrix.subEvents?.find((e) => e.id === ceremonyEvent.id);
    const brunchOut = rawMatrix.subEvents?.find((e) => e.id === brunchEvent.id);
    expect(welcomeOut?.allowedInvitationCodeIds).toHaveLength(115);
    expect(welcomeOut?.allowedInvitationCodeIds).toContain('inv-115');
    expect(welcomeOut?.attireRules).toBe('Cocktail Attire');
    expect(ceremonyOut?.allowedInvitationCodeIds).toEqual([]);
    expect(ceremonyOut?.attireRules).toBe('');
    expect(brunchOut?.allowedInvitationCodeIds).toHaveLength(26);

    // Distinct filter options sorted cleanly
    expect(rawMatrix.filterOptions).toEqual({
      partyTags: ['College Friends', 'Out of Town', 'VIP'],
      partyGroups: ['Bridal Party', 'Family'],
      householdNames: ['Patel Household', 'Smith Household'],
    });

    // Acceptance Criterion 2: exact output parity between $queryRaw path and fallback path
    const fallbackClientWithoutQueryRaw = {
      subEvent: testPrisma.subEvent,
      invitationCode: testPrisma.invitationCode,
    };
    const fallbackService = new SubEventService(fallbackClientWithoutQueryRaw);

    const fallbackMatrix = await fallbackService.getAccessMatrix({ page: 1, limit: 25 });
    expect(rawMatrix).toEqual(fallbackMatrix);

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
    expect(rawMatrix.submittedRsvpCountsByEvent).toBeDefined();
    expect(rawMatrix.submittedRsvpCountsByEvent[welcomeEvent.id]).toBeGreaterThan(25);
    expect(rawFiltered.submittedRsvpCountsByEvent).toEqual(
      fallbackFiltered.submittedRsvpCountsByEvent
    );

    // Scoped mode (includeAllAllowedIds: false): <= 3 SELECTs, page-scoped grants + RSVPs, and fallback parity
    const scopedSelects: Array<{ sql: string; rowCount: number; rows: unknown[] }> = [];
    const scopedSpy = jest
      .spyOn(pool, 'query')
      .mockImplementation(((...args: unknown[]) => {
        const firstArg = args[0] as string | { text?: string } | undefined;
        const sqlText =
          typeof firstArg === 'string'
            ? firstArg
            : firstArg && typeof firstArg === 'object' && typeof firstArg.text === 'string'
              ? firstArg.text
              : '';

        const result = (originalPoolQuery as (...a: unknown[]) => unknown)(...args);

        if (/^\s*(WITH\b|SELECT\b)/i.test(sqlText) && result && typeof (result as Promise<unknown>).then === 'function') {
          return (result as Promise<{ rows?: unknown[] }>).then((res) => {
            scopedSelects.push({
              sql: sqlText,
              rowCount: Array.isArray(res?.rows) ? res.rows.length : 0,
              rows: Array.isArray(res?.rows) ? res.rows : [],
            });
            return res;
          });
        }

        return result;
      }) as typeof pool.query);

    let rawScopedMatrix: Awaited<ReturnType<SubEventService['getAccessMatrix']>>;
    try {
      rawScopedMatrix = await rawService.getAccessMatrix({
        page: 1,
        limit: 25,
        includeAllAllowedIds: false,
      });
    } finally {
      scopedSpy.mockRestore();
    }

    expect(scopedSelects.length).toBeLessThanOrEqual(3);
    expect(scopedSelects).toHaveLength(3);
    const scopedMetaQuery = scopedSelects.find((q) => q.sql.includes('code_filters'));
    expect(scopedMetaQuery?.sql).toContain('sa."invitationCodeId" = ANY(');
    expect(scopedMetaQuery?.sql).toContain('sr."invitationCodeId" = ANY(');

    const scopedWelcome = rawScopedMatrix.subEvents?.find((e) => e.id === welcomeEvent.id);
    const scopedBrunch = rawScopedMatrix.subEvents?.find((e) => e.id === brunchEvent.id);
    expect(scopedWelcome?.allowedInvitationCodeIds).toHaveLength(25);
    expect(scopedWelcome?.allowedInvitationCodeIds).not.toContain('inv-115');
    expect(scopedBrunch?.allowedInvitationCodeIds).toHaveLength(5);
    expect(rawScopedMatrix.invitationCodes).toEqual(rawMatrix.invitationCodes);

    const fallbackScopedMatrix = await fallbackService.getAccessMatrix({
      page: 1,
      limit: 25,
      includeAllAllowedIds: false,
    });
    expect(rawScopedMatrix).toEqual(fallbackScopedMatrix);

    // Empty page handling: skips RSVP aggregation cleanly with no SQL errors and exact fallback parity
    const emptySelects: Array<{ sql: string }> = [];
    const emptySpy = jest
      .spyOn(pool, 'query')
      .mockImplementation(((...args: unknown[]) => {
        const firstArg = args[0] as string | { text?: string } | undefined;
        const sqlText =
          typeof firstArg === 'string'
            ? firstArg
            : firstArg && typeof firstArg === 'object' && typeof firstArg.text === 'string'
              ? firstArg.text
              : '';
        const result = (originalPoolQuery as (...a: unknown[]) => unknown)(...args);
        if (/^\s*(WITH\b|SELECT\b)/i.test(sqlText) && result && typeof (result as Promise<unknown>).then === 'function') {
          return (result as Promise<unknown>).then((res) => {
            emptySelects.push({ sql: sqlText });
            return res;
          });
        }
        return result;
      }) as typeof pool.query);

    let rawEmptyScoped: Awaited<ReturnType<SubEventService['getAccessMatrix']>>;
    try {
      rawEmptyScoped = await rawService.getAccessMatrix({
        page: 1,
        limit: 25,
        search: 'NO_SUCH_GUEST_MATCH',
        includeAllAllowedIds: false,
      });
    } finally {
      emptySpy.mockRestore();
    }

    expect(emptySelects.length).toBeLessThanOrEqual(3);
    const emptyMetaQuery = emptySelects.find((q) => q.sql.includes('code_filters'));
    expect(emptyMetaQuery?.sql).not.toContain('sub_event_rsvps');
    expect(rawEmptyScoped.invitationCodes).toEqual([]);
    expect((rawEmptyScoped.subEvents ?? []).every((e) => e.allowedInvitationCodeIds.length === 0)).toBe(true);

    const fallbackEmptyScoped = await fallbackService.getAccessMatrix({
      page: 1,
      limit: 25,
      search: 'NO_SUCH_GUEST_MATCH',
      includeAllAllowedIds: false,
    });
    expect(rawEmptyScoped).toEqual(fallbackEmptyScoped);

    const [rawEmptyDefault, fallbackEmptyDefault] = await Promise.all([
      rawService.getAccessMatrix({
        page: 1,
        limit: 25,
        search: 'NO_SUCH_GUEST_MATCH',
      }),
      fallbackService.getAccessMatrix({
        page: 1,
        limit: 25,
        search: 'NO_SUCH_GUEST_MATCH',
      }),
    ]);
    expect(rawEmptyDefault.invitationCodes).toEqual([]);
    expect(rawEmptyDefault).toEqual(fallbackEmptyDefault);

    // Opt-out metadata + scoped invitationCodeIds: zero code_filters CTEs, omitted filterOptions/subEvents, and fallback parity
    const optOutSelects: Array<{ sql: string }> = [];
    const optOutSpy = jest
      .spyOn(pool, 'query')
      .mockImplementation(((...args: unknown[]) => {
        const firstArg = args[0] as string | { text?: string } | undefined;
        const sqlText =
          typeof firstArg === 'string'
            ? firstArg
            : firstArg && typeof firstArg === 'object' && typeof firstArg.text === 'string'
              ? firstArg.text
              : '';
        const result = (originalPoolQuery as (...a: unknown[]) => unknown)(...args);
        if (/^\s*(WITH\b|SELECT\b)/i.test(sqlText) && result && typeof (result as Promise<unknown>).then === 'function') {
          return (result as Promise<unknown>).then((res) => {
            optOutSelects.push({ sql: sqlText });
            return res;
          });
        }
        return result;
      }) as typeof pool.query);

    let rawOptOut: Awaited<ReturnType<SubEventService['getAccessMatrix']>>;
    try {
      rawOptOut = await rawService.getAccessMatrix({
        page: 1,
        limit: 25,
        includeAllAllowedIds: false,
        includeFilterOptions: false,
        includeSubEventMetadata: false,
        invitationCodeIds: ['inv-001', 'inv-005', 'inv-115'],
      });
    } finally {
      optOutSpy.mockRestore();
    }

    expect(optOutSelects.length).toBeLessThanOrEqual(3);
    expect(optOutSelects.some((q) => q.sql.includes('code_filters'))).toBe(false);
    expect(optOutSelects.some((q) => q.sql.includes('page_extra_fields'))).toBe(true);
    expect(rawOptOut.filterOptions).toBeUndefined();
    expect(rawOptOut.subEvents).toBeUndefined();
    expect(rawOptOut.invitationCodes.map((c) => c.id)).toEqual(['inv-001', 'inv-005', 'inv-115']);

    const fallbackOptOut = await fallbackService.getAccessMatrix({
      page: 1,
      limit: 25,
      includeAllAllowedIds: false,
      includeFilterOptions: false,
      includeSubEventMetadata: false,
      invitationCodeIds: ['inv-001', 'inv-005', 'inv-115'],
    });
    expect(rawOptOut).toEqual(fallbackOptOut);
  });
});
