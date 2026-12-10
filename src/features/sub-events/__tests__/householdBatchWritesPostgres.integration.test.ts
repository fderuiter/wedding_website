/** @jest-environment node */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

import { Client } from 'pg';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  GUEST_INVITE_COOKIE,
  signGuestInviteSessionToken,
} from '@/core/auth/guestInviteSession';
import { POST as rsvpPost } from '@/app/api/rsvp/route';
import {
  GET as guestAddressGet,
  PUT as guestAddressPut,
} from '@/app/api/guest/address/route';
import { InvitationCodeAdminService } from '@/features/registry';
import { SubEventService } from '../service';

interface RecordedWireStatement {
  sql: string;
}

async function captureWireStatements<T>(
  run: () => Promise<T>
): Promise<{
  result: T;
  allStatements: RecordedWireStatement[];
  dataStatements: RecordedWireStatement[];
  txDataStatements: RecordedWireStatement[];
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

  try {
    const result = await run();
    const isDataStmt = (sql: string) =>
      /^\s*(WITH\b|SELECT\b|INSERT\b|UPDATE\b|DELETE\b)/i.test(sql);
    const dataStatements = allStatements.filter((stmt) => isDataStmt(stmt.sql));

    let inTx = false;
    const txDataStatements: RecordedWireStatement[] = [];
    for (const stmt of allStatements) {
      if (/^\s*BEGIN\b/i.test(stmt.sql)) {
        inTx = true;
        continue;
      }
      if (/^\s*(COMMIT|ROLLBACK)\b/i.test(stmt.sql)) {
        inTx = false;
        continue;
      }
      if (inTx && isDataStmt(stmt.sql)) {
        txDataStatements.push(stmt);
      }
    }

    return { result, allStatements, dataStatements, txDataStatements };
  } finally {
    querySpy.mockRestore();
  }
}

function createFallbackClientWithoutRaw(prismaClient: typeof prisma) {
  const stripRawFromTx = (tx: any) => ({
    appConfig: tx.appConfig,
    invitationCode: tx.invitationCode,
    householdMember: tx.householdMember,
    subEvent: tx.subEvent,
    subEventAccess: tx.subEventAccess,
    subEventRsvp: tx.subEventRsvp,
    subEventMemberRsvp: tx.subEventMemberRsvp,
    contentNode: tx.contentNode,
    snapshotVersion: tx.snapshotVersion,
  });

  return {
    appConfig: prismaClient.appConfig,
    invitationCode: prismaClient.invitationCode,
    householdMember: prismaClient.householdMember,
    subEvent: prismaClient.subEvent,
    subEventAccess: prismaClient.subEventAccess,
    subEventRsvp: prismaClient.subEventRsvp,
    subEventMemberRsvp: prismaClient.subEventMemberRsvp,
    contentNode: prismaClient.contentNode,
    snapshotVersion: prismaClient.snapshotVersion,
    $transaction: (fnOrArray: any) => {
      if (typeof fnOrArray === 'function') {
        return prismaClient.$transaction(
          (tx) => fnOrArray(stripRawFromTx(tx)),
          { maxWait: 10_000, timeout: 30_000 }
        );
      }
      return prismaClient.$transaction(fnOrArray);
    },
  };
}

async function seedHouseholdAndEvents(codePrefix: string) {
  const invite = await prisma.invitationCode.create({
    data: {
      code: `${codePrefix}_CODE`,
      guestName: 'Alex Mercer',
      householdName: 'The Mercer Household',
      email: 'alex@example.com',
      plusOneAllocations: 5,
      dietaryNotes: 'No shellfish',
      extraFields: { phone: '+15550101' },
      isSample: false,
    },
  });

  const memberSeeds = [
    { fullName: 'Alex Mercer', firstName: 'Alex', lastName: 'Mercer', role: 'PRIMARY', displayOrder: 0 },
    { fullName: 'Jordan Mercer', firstName: 'Jordan', lastName: 'Mercer', role: 'PARTNER', displayOrder: 1 },
    { fullName: 'Casey Mercer', firstName: 'Casey', lastName: 'Mercer', role: 'CHILD', displayOrder: 2 },
    { fullName: 'Morgan Mercer', firstName: 'Morgan', lastName: 'Mercer', role: 'CHILD', displayOrder: 3 },
    { fullName: 'Riley Guest', firstName: 'Riley', lastName: 'Guest', role: 'PLUS_ONE', displayOrder: 4 },
    { fullName: 'Open Plus-One Slot', firstName: null, lastName: null, role: 'PLUS_ONE', displayOrder: 5 },
  ];

  const members = await Promise.all(
    memberSeeds.map((m) =>
      prisma.householdMember.create({
        data: {
          invitationCodeId: invite.id,
          fullName: m.fullName,
          firstName: m.firstName,
          lastName: m.lastName,
          role: m.role,
          email: m.displayOrder === 0 ? 'alex@example.com' : null,
          phone: null,
          dietaryNotes: m.displayOrder === 0 ? 'No shellfish' : null,
          tags: [],
          displayOrder: m.displayOrder,
          seatNumber: m.displayOrder + 1,
        },
      })
    )
  );

  const subEvents = [];
  for (let i = 0; i < 6; i += 1) {
    const isPrivate = i % 2 === 1;
    const se = await prisma.subEvent.create({
      data: {
        title: `${codePrefix} Event ${i + 1}`,
        isPrivate,
        mealOptions: [
          { id: `meal-a-${i}`, label: 'Herb Salmon', dietaryTags: ['gluten-free'] },
          { id: `meal-b-${i}`, label: 'Wild Mushroom Risotto', dietaryTags: ['vegan'] },
        ],
        customQuestions: [
          {
            id: `q-shuttle-${i}`,
            prompt: 'Shuttle needed?',
            type: 'choice',
            required: false,
            options: ['Yes', 'No'],
          },
        ],
      },
    });
    if (isPrivate) {
      await prisma.subEventAccess.create({
        data: {
          subEventId: se.id,
          invitationCodeId: invite.id,
        },
      });
    }
    subEvents.push(se);
  }

  return { invite, members, subEvents };
}

describe('Household batch writes PostgreSQL wire-level integration', () => {
  beforeEach(async () => {
    await prisma.$transaction([
      prisma.subEventMemberRsvp.deleteMany(),
      prisma.subEventRsvp.deleteMany(),
      prisma.subEventAccess.deleteMany(),
      prisma.householdMember.deleteMany(),
      prisma.subEvent.deleteMany(),
      prisma.invitationCode.deleteMany(),
    ]);

    await prisma.appConfig.upsert({
      where: { id: 'global' },
      create: {
        id: 'global',
        partner1Name: 'Alex',
        partner2Name: 'Jordan',
        rsvpOpen: true,
        rsvpDeadlineDate: '',
        timezone: 'America/Chicago',
      },
      update: {
        rsvpOpen: true,
        rsvpDeadlineDate: '',
        timezone: 'America/Chicago',
      },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('POST /api/rsvp executes at most 8 data statements (and <= 6 tx queries) for 6 members and 6 events on initial and repeat saves', async () => {
    const { invite, members, subEvents } = await seedHouseholdAndEvents('WIRE6X6');
    const token = await signGuestInviteSessionToken({
      code: invite.code,
      guestName: invite.guestName,
    });

    const buildPayload = (suffix: string) => ({
      partyMembers: members.map((m, idx) => ({
        id: m.id,
        fullName: idx === 5 ? `Taylor Claimed ${suffix}` : `${m.fullName.split(' ')[0]} Mercer ${suffix}`,
        dietaryNotes: idx % 2 === 0 ? `Nut-free ${suffix}` : null,
      })),
      rsvps: subEvents.map((se, seIdx) => ({
        subEventId: se.id,
        status: 'attending' as const,
        dietaryNotes: seIdx === 0 ? `Allergy note ${suffix}` : '',
        customAnswers: { [`q-shuttle-${seIdx}`]: seIdx % 2 === 0 ? 'Yes' : 'No' },
        memberRsvps: members.map((m, mIdx) => ({
          householdMemberId: m.id,
          status: (mIdx < 5 || seIdx % 2 === 0 ? 'attending' : 'declined') as 'attending' | 'declined',
          mealOptionId:
            mIdx < 5 || seIdx % 2 === 0
              ? (mIdx % 2 === 0 ? `meal-a-${seIdx}` : `meal-b-${seIdx}`)
              : null,
          dietaryNotes: mIdx === 0 ? `Primary note ${suffix}` : null,
        })),
      })),
    });

    const firstReq = new NextRequest('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${GUEST_INVITE_COOKIE}=${token}`,
      },
      body: JSON.stringify(buildPayload('V1')),
    });

    const firstCapture = await captureWireStatements(() => rsvpPost(firstReq, {}));
    const firstJson = await firstCapture.result.json();

    expect(firstCapture.result.status).toBe(200);
    expect(firstJson.success).toBe(true);
    expect(firstJson.data).toHaveLength(6);
    expect(firstCapture.dataStatements.length).toBeLessThanOrEqual(8);
    expect(firstCapture.txDataStatements.length).toBeLessThanOrEqual(6);

    const repeatReq = new NextRequest('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${GUEST_INVITE_COOKIE}=${token}`,
      },
      body: JSON.stringify(buildPayload('V2')),
    });

    const repeatCapture = await captureWireStatements(() => rsvpPost(repeatReq, {}));
    const repeatJson = await repeatCapture.result.json();

    expect(repeatCapture.result.status).toBe(200);
    expect(repeatJson.success).toBe(true);
    expect(repeatJson.data).toHaveLength(6);
    expect(repeatCapture.dataStatements.length).toBeLessThanOrEqual(8);
    expect(repeatCapture.txDataStatements.length).toBeLessThanOrEqual(6);

    const storedMembers = await prisma.householdMember.findMany({
      where: { invitationCodeId: invite.id },
      orderBy: { displayOrder: 'asc' },
    });
    expect(storedMembers[5].fullName).toBe('Taylor Claimed V2');
    expect(storedMembers[0].dietaryNotes).toBe('Nut-free V2');

    const storedMemberRsvps = await prisma.subEventMemberRsvp.findMany({
      where: { subEventRsvp: { invitationCodeId: invite.id } },
    });
    expect(storedMemberRsvps).toHaveLength(36);
  });

  it('produces identical InvitationCode, HouseholdMember, SubEventRsvp, and SubEventMemberRsvp state between bulk SQL and Prisma fallback paths', async () => {
    const bulkSeed = await seedHouseholdAndEvents('BULK');
    const fallbackSeed = await seedHouseholdAndEvents('FALLBACK');

    const fixedNow = new Date('2026-06-15T18:00:00.000Z');
    const bulkService = new SubEventService(prisma as any);
    const fallbackService = new SubEventService(createFallbackClientWithoutRaw(prisma) as any);

    const runScenario = async (
      svc: SubEventService,
      seed: Awaited<ReturnType<typeof seedHouseholdAndEvents>>
    ) => {
      await svc.submitSubEventRsvps(
        seed.invite.code,
        seed.subEvents.map((se, seIdx) => ({
          subEventId: se.id,
          status: 'attending',
          plusOneCount: 0,
          dietaryNotes: seIdx === 0 ? 'Peanut allergy' : '',
          customAnswers: { [`q-shuttle-${seIdx}`]: seIdx % 2 === 0 ? 'Yes' : 'No' },
          memberRsvps: seed.members.map((m, mIdx) => ({
            householdMemberId: m.id,
            status: mIdx < 5 ? 'attending' : 'declined',
            mealOptionId: mIdx < 5 ? (mIdx % 2 === 0 ? `meal-a-${seIdx}` : `meal-b-${seIdx}`) : null,
            dietaryNotes: mIdx === 1 ? 'Vegetarian' : null,
          })),
        })),
        fixedNow,
        {
          partyMembers: seed.members.map((m, idx) => ({
            id: m.id,
            fullName: idx === 5 ? 'Taylor Morgan' : m.fullName,
            dietaryNotes: idx === 0 ? 'No shellfish' : idx === 1 ? 'Vegetarian' : null,
          })),
        }
      );

      // Follow-up partial update on first 2 events to verify prior-RSVP merging parity
      await svc.submitSubEventRsvps(
        seed.invite.code,
        seed.subEvents.slice(0, 2).map((se, seIdx) => ({
          subEventId: se.id,
          status: seIdx === 0 ? 'declined' : 'attending',
          plusOneCount: 0,
          dietaryNotes: seIdx === 1 ? 'Updated dairy-free' : '',
          customAnswers: seIdx === 1 ? { [`q-shuttle-${seIdx}`]: 'Yes' } : {},
          memberRsvps: seed.members.map((m, mIdx) => ({
            householdMemberId: m.id,
            status: seIdx === 0 ? 'declined' : 'attending',
            mealOptionId: seIdx === 0 ? null : `meal-b-${seIdx}`,
            dietaryNotes: seIdx === 1 && mIdx === 5 ? 'Celiac' : null,
          })),
        })),
        fixedNow
      );
    };

    await runScenario(bulkService, bulkSeed);
    await runScenario(fallbackService, fallbackSeed);

    const snapshotHousehold = async (
      seed: Awaited<ReturnType<typeof seedHouseholdAndEvents>>,
      prefix: string
    ) => {
      const inviteRow = await prisma.invitationCode.findUniqueOrThrow({
        where: { id: seed.invite.id },
      });
      const memberRows = await prisma.householdMember.findMany({
        where: { invitationCodeId: seed.invite.id },
        orderBy: { displayOrder: 'asc' },
      });
      const rsvpRows = await prisma.subEventRsvp.findMany({
        where: { invitationCodeId: seed.invite.id },
        include: {
          subEvent: { select: { title: true } },
          memberRsvps: {
            include: { householdMember: { select: { displayOrder: true } } },
          },
        },
      });

      const normalizeTitle = (s: string) => s.replaceAll(prefix, 'PREFIX');
      const extra = (inviteRow.extraFields ?? {}) as Record<string, any>;
      const normalizedExtra = {
        ...extra,
        mealSummary: typeof extra.mealSummary === 'string' ? normalizeTitle(extra.mealSummary) : extra.mealSummary,
        customAnswersSummary:
          typeof extra.customAnswersSummary === 'string'
            ? normalizeTitle(extra.customAnswersSummary)
            : extra.customAnswersSummary,
        mealSelections: Array.isArray(extra.mealSelections)
          ? extra.mealSelections.map((entry: any) => ({
            subEventTitle: normalizeTitle(entry.subEventTitle),
            selections: entry.selections,
          }))
          : extra.mealSelections,
        customAnswers: Array.isArray(extra.customAnswers)
          ? extra.customAnswers.map((entry: any) => ({
            subEventTitle: normalizeTitle(entry.subEventTitle),
            answers: entry.answers,
          }))
          : extra.customAnswers,
        eventRsvps: Array.isArray(extra.eventRsvps)
          ? extra.eventRsvps
            .map((entry: any) => ({
              subEventTitle: normalizeTitle(entry.subEventTitle),
              status: entry.status,
              plusOneCount: entry.plusOneCount,
            }))
            .sort((a: any, b: any) => a.subEventTitle.localeCompare(b.subEventTitle))
          : extra.eventRsvps,
      };

      return {
        invite: {
          guestName: inviteRow.guestName,
          used: inviteRow.used,
          hasUsedAt: Boolean(inviteRow.usedAt),
          plusOneFirstName: inviteRow.plusOneFirstName,
          plusOneLastName: inviteRow.plusOneLastName,
          dietaryNotes: inviteRow.dietaryNotes,
          extraFields: normalizedExtra,
        },
        members: memberRows.map((m) => ({
          displayOrder: m.displayOrder,
          fullName: m.fullName,
          firstName: m.firstName,
          lastName: m.lastName,
          role: m.role,
          dietaryNotes: m.dietaryNotes,
        })),
        rsvps: rsvpRows
          .map((r) => ({
            subEventTitle: normalizeTitle(r.subEvent.title),
            status: r.status,
            plusOneCount: r.plusOneCount,
            dietaryNotes: r.dietaryNotes,
            mealSelections: r.mealSelections,
            customAnswers: r.customAnswers,
            plusOneNames: r.plusOneNames,
            memberRsvps: r.memberRsvps
              .map((mr) => ({
                displayOrder: mr.householdMember.displayOrder,
                status: mr.status,
                mealOptionId: mr.mealOptionId,
                dietaryNotes: mr.dietaryNotes,
              }))
              .sort((a, b) => a.displayOrder - b.displayOrder),
          }))
          .sort((a, b) => a.subEventTitle.localeCompare(b.subEventTitle)),
      };
    };

    const bulkSnapshot = await snapshotHousehold(bulkSeed, 'BULK');
    const fallbackSnapshot = await snapshotHousehold(fallbackSeed, 'FALLBACK');

    expect(bulkSnapshot).toEqual(fallbackSnapshot);
  });

  it('PUT /api/guest/address commits a 6-member save in at most 5 data statements and rolls back atomically on failure', async () => {
    const { invite, members } = await seedHouseholdAndEvents('ADDRPUT');
    const token = await signGuestInviteSessionToken({
      code: invite.code,
      guestName: invite.guestName,
    });

    const validReq = new NextRequest('http://localhost:3000/api/guest/address', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${GUEST_INVITE_COOKIE}=${token}`,
      },
      body: JSON.stringify({
        householdName: 'The Updated Mercer Household',
        addressLine1: '742 Evergreen Terrace',
        city: 'Springfield',
        state: 'IL',
        zipCode: '62704',
        country: 'United States',
        members: members.map((m, idx) => ({
          id: m.id,
          fullName: idx === 5 ? 'Taylor Claimed' : `${m.fullName} Jr`,
          dietaryNotes: `Note ${idx}`,
        })),
      }),
    });

    const putCapture = await captureWireStatements(() => guestAddressPut(validReq));
    const putJson = await putCapture.result.json();

    expect(putCapture.result.status).toBe(200);
    expect(putJson.success).toBe(true);
    expect(putCapture.dataStatements.length).toBeLessThanOrEqual(5);

    const updatedMembers = await prisma.householdMember.findMany({
      where: { invitationCodeId: invite.id },
      orderBy: { displayOrder: 'asc' },
    });
    expect(updatedMembers[0].fullName).toBe('Alex Mercer Jr');
    expect(updatedMembers[5].fullName).toBe('Taylor Claimed');

    // Validate-before-write: invalid placeholder on last member must not update earlier members
    const invalidReq = new NextRequest('http://localhost:3000/api/guest/address', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${GUEST_INVITE_COOKIE}=${token}`,
      },
      body: JSON.stringify({
        members: updatedMembers.map((m, idx) => ({
          id: m.id,
          fullName: idx === 5 ? 'Plus-One #1' : `Should Not Save ${idx}`,
        })),
      }),
    });

    const invalidRes = await guestAddressPut(invalidReq);
    expect(invalidRes.status).toBe(400);

    const afterInvalidMembers = await prisma.householdMember.findMany({
      where: { invitationCodeId: invite.id },
      orderBy: { displayOrder: 'asc' },
    });
    expect(afterInvalidMembers[0].fullName).toBe('Alex Mercer Jr');

    // Rollback on failure: fail invitationCode.update inside the real Postgres transaction
    // after bulkUpdateHouseholdMembers has already executed against PostgreSQL.
    let executeRawCalled = false;
    const originalTx = prisma.$transaction.bind(prisma);
    const txSpy = jest.spyOn(prisma, '$transaction').mockImplementation((async (fnOrArray: any, opts?: any) => {
      if (typeof fnOrArray === 'function') {
        return originalTx(async (tx: any) => {
          const wrappedTx = new Proxy(tx, {
            get(target, prop, receiver) {
              if (prop === '$executeRaw') {
                return (...args: unknown[]) => {
                  executeRawCalled = true;
                  return target.$executeRaw(...args);
                };
              }
              if (prop === 'invitationCode') {
                return new Proxy(target.invitationCode, {
                  get(icTarget, icProp, icReceiver) {
                    if (icProp === 'update') {
                      return async () => {
                        throw new Error('Simulated invitationCode update failure');
                      };
                    }
                    return Reflect.get(icTarget, icProp, icReceiver);
                  },
                });
              }
              return Reflect.get(target, prop, receiver);
            },
          });
          return fnOrArray(wrappedTx);
        }, opts);
      }
      return originalTx(fnOrArray, opts);
    }) as typeof prisma.$transaction);

    try {
      const rollbackReq = new NextRequest('http://localhost:3000/api/guest/address', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${GUEST_INVITE_COOKIE}=${token}`,
        },
        body: JSON.stringify({
          members: updatedMembers.map((m, idx) => ({
            id: m.id,
            fullName: `Rolled Back ${idx}`,
          })),
        }),
      });

      const rollbackRes = await guestAddressPut(rollbackReq);
      expect(rollbackRes.status).toBe(500);
      expect(executeRawCalled).toBe(true);
    } finally {
      txSpy.mockRestore();
    }

    const afterRollbackMembers = await prisma.householdMember.findMany({
      where: { invitationCodeId: invite.id },
      orderBy: { displayOrder: 'asc' },
    });
    expect(afterRollbackMembers[0].fullName).toBe('Alex Mercer Jr');
    expect(afterRollbackMembers[5].fullName).toBe('Taylor Claimed');
  });

  it('GET /api/guest/address materializes 6 missing household members in at most 3 data statements on first visit', async () => {
    const invite = await prisma.invitationCode.create({
      data: {
        code: 'ADDRGET_FIRST',
        guestName: 'Morgan FirstVisit',
        householdName: 'The FirstVisit Household',
        email: 'morgan@example.com',
        plusOneAllocations: 5,
        isSample: false,
      },
    });
    const token = await signGuestInviteSessionToken({
      code: invite.code,
      guestName: invite.guestName,
    });

    const getReq = new NextRequest('http://localhost:3000/api/guest/address?includeRoster=1', {
      method: 'GET',
      headers: {
        Cookie: `${GUEST_INVITE_COOKIE}=${token}`,
      },
    });

    const getCapture = await captureWireStatements(() => guestAddressGet(getReq));
    const getJson = await getCapture.result.json();

    expect(getCapture.result.status).toBe(200);
    expect(getJson.success).toBe(true);
    expect(getJson.data.members).toHaveLength(6);
    expect(getCapture.dataStatements.length).toBeLessThanOrEqual(3);

    const materializedRows = await prisma.householdMember.findMany({
      where: { invitationCodeId: invite.id },
      orderBy: { displayOrder: 'asc' },
    });
    expect(materializedRows).toHaveLength(6);
  });

  it('reconciles SubEventRsvp fields and InvitationCode.extraFields.mealSummary in-transaction when removing an attending companion via update, updateBatch, and importBatch', async () => {
    const adminService = new InvitationCodeAdminService();
    const reception = await prisma.subEvent.create({
      data: {
        title: 'Reception Dinner',
        isPrivate: false,
        mealOptions: [
          { id: 'meal-steak', label: 'Filet Mignon' },
          { id: 'meal-veg', label: 'Mushroom Risotto' },
        ],
      },
    });

    const seedDeclinedPrimaryAttendingCompanion = async (code: string, primaryName: string, companionName: string) => {
      const invite = await prisma.invitationCode.create({
        data: {
          code,
          guestName: primaryName,
          used: true,
          plusOneAllocations: 1,
          plusOneFirstName: companionName.split(' ')[0],
          plusOneLastName: companionName.split(' ')[1] ?? '',
          extraFields: {
            plusOneNames: [companionName],
            mealSummary: `Reception Dinner: ${companionName}: Mushroom Risotto`,
          },
          isSample: false,
          members: {
            create: [
              { fullName: primaryName, role: 'PRIMARY', displayOrder: 0, seatNumber: 1 },
              { fullName: companionName, role: 'COMPANION', displayOrder: 1, seatNumber: 2 },
            ],
          },
        },
        include: { members: { orderBy: { displayOrder: 'asc' } } },
      });

      await prisma.subEventRsvp.create({
        data: {
          subEventId: reception.id,
          invitationCodeId: invite.id,
          status: 'attending',
          plusOneCount: 1,
          plusOneNames: [companionName],
          mealSelections: ['meal-veg'],
          memberRsvps: {
            create: [
              { householdMemberId: invite.members[0].id, status: 'declined', mealOptionId: null },
              { householdMemberId: invite.members[1].id, status: 'attending', mealOptionId: 'meal-veg' },
            ],
          },
        },
      });

      return invite;
    };

    // 1. InvitationCodeAdminService.update
    const invUpdate = await seedDeclinedPrimaryAttendingCompanion('REC-UPD', 'Alice Primary', 'Bob Companion');
    await adminService.update(invUpdate.id, {
      guestName: 'Alice Primary',
      plusOneAllocations: 0,
      plusOneFirstName: '',
      plusOneLastName: '',
      extraFields: { plusOneNames: [] },
    });

    const rsvpAfterUpdate = await prisma.subEventRsvp.findUniqueOrThrow({
      where: {
        subEventId_invitationCodeId: { subEventId: reception.id, invitationCodeId: invUpdate.id },
      },
    });
    const inviteAfterUpdate = await prisma.invitationCode.findUniqueOrThrow({ where: { id: invUpdate.id } });
    expect(rsvpAfterUpdate.status).toBe('declined');
    expect(rsvpAfterUpdate.plusOneCount).toBe(0);
    expect(rsvpAfterUpdate.plusOneNames).toEqual([]);
    expect(rsvpAfterUpdate.mealSelections).toEqual([]);
    expect((inviteAfterUpdate.extraFields as Record<string, unknown>)?.mealSummary || '').toBe('');

    // 2. InvitationCodeAdminService.updateBatch
    const invBatch = await seedDeclinedPrimaryAttendingCompanion('REC-BATCH', 'Cara Primary', 'Dan Companion');
    await adminService.updateBatch([invBatch.id], {
      plusOneAllocations: 0,
    });

    const rsvpAfterBatch = await prisma.subEventRsvp.findUniqueOrThrow({
      where: {
        subEventId_invitationCodeId: { subEventId: reception.id, invitationCodeId: invBatch.id },
      },
    });
    const inviteAfterBatch = await prisma.invitationCode.findUniqueOrThrow({ where: { id: invBatch.id } });
    expect(rsvpAfterBatch.status).toBe('declined');
    expect(rsvpAfterBatch.plusOneCount).toBe(0);
    expect(rsvpAfterBatch.plusOneNames).toEqual([]);
    expect(rsvpAfterBatch.mealSelections).toEqual([]);
    expect((inviteAfterBatch.extraFields as Record<string, unknown>)?.mealSummary || '').toBe('');

    // 3. InvitationCodeAdminService.importBatch (update strategy)
    const invImport = await seedDeclinedPrimaryAttendingCompanion('REC-IMPORT', 'Eva Primary', 'Finn Companion');
    await adminService.importBatch(
      [
        {
          code: 'REC-IMPORT',
          guestName: 'Eva Primary',
          plusOneAllocations: 0,
          plusOneFirstName: '',
          plusOneLastName: '',
        },
      ],
      'update'
    );

    const rsvpAfterImport = await prisma.subEventRsvp.findUniqueOrThrow({
      where: {
        subEventId_invitationCodeId: { subEventId: reception.id, invitationCodeId: invImport.id },
      },
    });
    const inviteAfterImport = await prisma.invitationCode.findUniqueOrThrow({ where: { id: invImport.id } });
    expect(rsvpAfterImport.status).toBe('declined');
    expect(rsvpAfterImport.plusOneCount).toBe(0);
    expect(rsvpAfterImport.plusOneNames).toEqual([]);
    expect(rsvpAfterImport.mealSelections).toEqual([]);
    expect((inviteAfterImport.extraFields as Record<string, unknown>)?.mealSummary || '').toBe('');
  });

  it('reconciles SubEventRsvp.plusOneNames and extraFields.mealSummary on PUT /api/guest/address companion rename without attributing meals to a declined primary guest', async () => {
    const reception = await prisma.subEvent.create({
      data: {
        title: 'Reception Dinner',
        isPrivate: false,
        mealOptions: [
          { id: 'meal-salmon', label: 'Herb Salmon' },
          { id: 'meal-risotto', label: 'Mushroom Risotto' },
        ],
      },
    });

    const invite = await prisma.invitationCode.create({
      data: {
        code: 'RENAME-COMP',
        guestName: 'Primary Declined',
        used: true,
        plusOneAllocations: 1,
        plusOneFirstName: 'Old',
        plusOneLastName: 'Companion',
        extraFields: {
          plusOneNames: ['Old Companion'],
          mealSummary: 'Reception Dinner: Old Companion: Mushroom Risotto',
        },
        isSample: false,
        members: {
          create: [
            { fullName: 'Primary Declined', role: 'PRIMARY', displayOrder: 0, seatNumber: 1 },
            { fullName: 'Old Companion', role: 'COMPANION', displayOrder: 1, seatNumber: 2 },
          ],
        },
      },
      include: { members: { orderBy: { displayOrder: 'asc' } } },
    });

    await prisma.subEventRsvp.create({
      data: {
        subEventId: reception.id,
        invitationCodeId: invite.id,
        status: 'attending',
        plusOneCount: 1,
        plusOneNames: ['Old Companion'],
        mealSelections: ['meal-risotto'],
        memberRsvps: {
          create: [
            { householdMemberId: invite.members[0].id, status: 'declined', mealOptionId: null },
            { householdMemberId: invite.members[1].id, status: 'attending', mealOptionId: 'meal-risotto' },
          ],
        },
      },
    });

    const token = await signGuestInviteSessionToken({
      code: invite.code,
      guestName: invite.guestName,
    });

    const putReq = new NextRequest('http://localhost:3000/api/guest/address', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${GUEST_INVITE_COOKIE}=${token}`,
      },
      body: JSON.stringify({
        members: [
          { id: invite.members[0].id, fullName: 'Primary Declined' },
          { id: invite.members[1].id, fullName: 'Renamed Companion' },
        ],
      }),
    });

    const putRes = await guestAddressPut(putReq);
    expect(putRes.status).toBe(200);

    const updatedRsvp = await prisma.subEventRsvp.findUniqueOrThrow({
      where: {
        subEventId_invitationCodeId: { subEventId: reception.id, invitationCodeId: invite.id },
      },
    });
    const updatedInvite = await prisma.invitationCode.findUniqueOrThrow({
      where: { id: invite.id },
    });

    expect(updatedRsvp.status).toBe('attending');
    // 1 attending member total -> plusOneCount = Math.max(0, 1 - 1) = 0
    expect(updatedRsvp.plusOneCount).toBe(0);
    expect(updatedRsvp.plusOneNames).toEqual(['Renamed Companion']);
    expect(updatedRsvp.mealSelections).toEqual(['meal-risotto']);

    const mealSummary = String((updatedInvite.extraFields as Record<string, unknown>)?.mealSummary ?? '');
    expect(mealSummary).toContain('Renamed Companion');
    expect(mealSummary).toContain('Mushroom Risotto');
    expect(mealSummary).not.toContain('Old Companion');
    expect(mealSummary).not.toContain('Primary Declined');
  });
});
