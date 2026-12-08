/** @jest-environment node */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { SubEventService } from '@/features/sub-events';
import {
  InvitationCodeAdminService,
  OPEN_PLUS_ONE_PLACEHOLDER,
  getAttendanceStatus,
} from '@/features/registry';
// eslint-disable-next-line no-restricted-imports
import { projectHouseholdScalarsInTx } from '@/features/registry/invitation-code.admin.service';
import { POST as submitPublicAddress } from '@/app/api/guest/address/public/route';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';

describe('Relational Household Members & Per-Member RSVPs (DB Integration)', () => {
  jest.setTimeout(30_000);
  const subEventService = new SubEventService();
  const invitationAdminService = new InvitationCodeAdminService();

  beforeEach(async () => {
    resetRateLimitsForTesting();
    await prisma.$transaction([
      prisma.subEventMemberRsvp.deleteMany(),
      prisma.subEventRsvp.deleteMany(),
      prisma.subEventAccess.deleteMany(),
      prisma.householdMember.deleteMany(),
      prisma.invitationCode.deleteMany(),
      prisma.subEvent.deleteMany(),
      prisma.seatingTable.deleteMany(),
      prisma.appConfig.deleteMany(),
      prisma.snapshotVersion.deleteMany(),
    ]);
  });

  afterAll(async () => {
    await prisma.$transaction([
      prisma.subEventMemberRsvp.deleteMany(),
      prisma.subEventRsvp.deleteMany(),
      prisma.subEventAccess.deleteMany(),
      prisma.householdMember.deleteMany(),
      prisma.invitationCode.deleteMany(),
      prisma.subEvent.deleteMany(),
      prisma.seatingTable.deleteMany(),
      prisma.appConfig.deleteMany(),
      prisma.snapshotVersion.deleteMany(),
    ]);
    await prisma.$disconnect();
  });

  it('idempotently backfills legacy InvitationCode and SubEventRsvp rows into HouseholdMember and SubEventMemberRsvp without data loss', async () => {
    const table = await prisma.seatingTable.create({
      data: {
        name: 'Table Orchid',
        capacity: 8,
      },
    });

    const subEvent = await prisma.subEvent.create({
      data: {
        title: 'Reception Dinner',
        location: 'Grand Ballroom',
        isPrivate: false,
        mealOptions: [
          { id: 'meal-halibut', label: 'Pan-Seared Halibut', dietaryTags: ['gluten-free'] },
          { id: 'meal-risotto', label: 'Wild Mushroom Risotto', dietaryTags: ['vegetarian'] },
        ],
      },
    });

    const inv = await prisma.invitationCode.create({
      data: {
        code: 'LEGACYHH',
        guestName: 'Clara Bennett',
        email: 'clara@example.com',
        dietaryNotes: 'Gluten-free',
        partyTags: ['family'],
        plusOneAllocations: 2,
        plusOneFirstName: 'Julian',
        plusOneLastName: 'Bennett',
        extraFields: {
          phone: '+1-555-0200',
          plusOneNames: ['Julian Bennett', 'Nora Bennett (Child)'],
        },
        tableId: table.id,
        seatNumber: 1,
        plusOneSeatNumbers: [2, 3],
        used: true,
      },
    });

    const rsvp = await prisma.subEventRsvp.create({
      data: {
        invitationCodeId: inv.id,
        subEventId: subEvent.id,
        status: 'attending',
        plusOneCount: 2,
        dietaryNotes: 'No walnuts',
        mealSelections: ['meal-halibut', 'meal-risotto', 'meal-halibut'],
        plusOneNames: ['Julian Bennett', 'Nora Bennett (Child)'],
      },
    });

    const migrationSqlPath = path.join(
      process.cwd(),
      'prisma/migrations/20261125000000_add_household_members_and_member_rsvps/migration.sql'
    );
    const fullSql = readFileSync(migrationSqlPath, 'utf8');
    const backfillIndex = fullSql.indexOf('-- Idempotent Backfill 1:');
    expect(backfillIndex).toBeGreaterThan(0);
    const backfillStatements = fullSql
      .slice(backfillIndex)
      .split(/;\s*\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    // Execute backfill twice to verify strict idempotency
    for (let pass = 0; pass < 2; pass += 1) {
      for (const stmt of backfillStatements) {
        await prisma.$executeRawUnsafe(`${stmt};`);
      }
    }

    const members = await prisma.householdMember.findMany({
      where: { invitationCodeId: inv.id },
      orderBy: [{ displayOrder: 'asc' }],
    });
    expect(members).toHaveLength(3);
    expect(members[0]).toMatchObject({
      fullName: 'Clara Bennett',
      firstName: 'Clara',
      lastName: 'Bennett',
      role: 'PRIMARY',
      email: 'clara@example.com',
      phone: '+1-555-0200',
      dietaryNotes: 'Gluten-free',
      seatNumber: 1,
      displayOrder: 0,
    });
    expect(members[1]).toMatchObject({
      fullName: 'Julian Bennett',
      firstName: 'Julian',
      lastName: 'Bennett',
      role: 'PARTNER',
      seatNumber: 2,
      displayOrder: 1,
    });
    expect(members[2]).toMatchObject({
      fullName: 'Nora Bennett (Child)',
      role: 'CHILD',
      tags: ['kids'],
      seatNumber: 3,
      displayOrder: 2,
    });

    const memberRsvps = await prisma.subEventMemberRsvp.findMany({
      where: { subEventRsvpId: rsvp.id },
      include: { householdMember: true },
      orderBy: [{ householdMember: { displayOrder: 'asc' } }],
    });
    expect(memberRsvps).toHaveLength(3);
    expect(memberRsvps.map((mr) => mr.status)).toEqual(['attending', 'attending', 'attending']);
    expect(memberRsvps.map((mr) => mr.mealOptionId)).toEqual([
      'meal-halibut',
      'meal-risotto',
      'meal-halibut',
    ]);
    expect(memberRsvps[0]?.dietaryNotes).toBe('No walnuts');
  });

  it('supports solo partner attendance when PRIMARY declines without erasing HouseholdMember profiles or companion names', async () => {
    await prisma.appConfig.create({
      data: {
        id: 'singleton',
        rsvpOpen: true,
      },
    });

    const subEvent = await prisma.subEvent.create({
      data: {
        title: 'Ceremony & Dinner',
        location: 'Garden Pavilion',
        isPrivate: false,
        mealOptions: [
          { id: 'meal-salmon', label: 'Roasted Salmon', dietaryTags: ['nut-free'] },
          { id: 'meal-pasta', label: 'Handmade Pasta', dietaryTags: ['vegetarian'] },
        ],
      },
    });

    const inv = await prisma.invitationCode.create({
      data: {
        code: 'SOLOPART',
        guestName: 'Hannah Park',
        householdName: 'Park Household',
        plusOneAllocations: 1,
        plusOneFirstName: 'David',
        plusOneLastName: 'Park',
        members: {
          create: [
            {
              fullName: 'Hannah Park',
              firstName: 'Hannah',
              lastName: 'Park',
              role: 'PRIMARY',
              displayOrder: 0,
              dietaryNotes: 'Dairy-free',
            },
            {
              fullName: 'David Park',
              firstName: 'David',
              lastName: 'Park',
              role: 'PARTNER',
              displayOrder: 1,
              email: 'david@example.com',
              dietaryNotes: 'Nut allergy',
            },
          ],
        },
      },
      include: { members: { orderBy: [{ displayOrder: 'asc' }] } },
    });

    const primaryMember = inv.members[0]!;
    const partnerMember = inv.members[1]!;

    await subEventService.submitSubEventRsvps(inv.code, [
      {
        subEventId: subEvent.id,
        plusOneCount: 0,
        dietaryNotes: '',
        memberRsvps: [
          {
            householdMemberId: primaryMember.id,
            status: 'declined',
            mealOptionId: null,
            dietaryNotes: null,
          },
          {
            householdMemberId: partnerMember.id,
            status: 'attending',
            mealOptionId: 'meal-salmon',
            dietaryNotes: 'Extra lemon, nut allergy',
          },
        ],
      },
    ]);

    const updatedInv = await prisma.invitationCode.findUniqueOrThrow({
      where: { id: inv.id },
      include: {
        members: { orderBy: [{ displayOrder: 'asc' }] },
        subEventRsvps: { include: { memberRsvps: true } },
      },
    });

    // Both HouseholdMember profiles AND companion scalar names are preserved intact
    expect(updatedInv.members).toHaveLength(2);
    expect(updatedInv.plusOneFirstName).toBe('David');
    expect(updatedInv.plusOneLastName).toBe('Park');
    expect(getAttendanceStatus(updatedInv as any)).toBe('attending');
    expect(updatedInv.subEventRsvps[0]?.status).toBe('attending');
    expect(updatedInv.subEventRsvps[0]?.plusOneCount).toBe(0);

    const summary = await subEventService.getRsvpSummary();
    const eventSummary = summary.subEvents.find((s) => s.subEventId === subEvent.id);
    expect(eventSummary).toBeDefined();
    expect(eventSummary?.attendingCount).toBe(1);
    expect(eventSummary?.attendingHeadcount).toBe(1);
    expect(eventSummary?.mealCounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ optionId: 'meal-salmon', count: 1 }),
      ])
    );
  });

  it('persists PRIMARY, PARTNER, and CHILD HouseholdMember rows on public address collection', async () => {
    await prisma.appConfig.create({
      data: { id: 'singleton' },
    });

    const req = new NextRequest('http://localhost:3000/api/guest/address/public', {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        guestName: 'Maya Lin',
        householdName: 'The Lin-Choi Family',
        email: 'maya@example.com',
        phone: '+1-555-0300',
        dietaryNotes: 'Pescatarian',
        partner: {
          fullName: 'Daniel Choi',
          email: 'daniel@example.com',
          phone: '+1-555-0301',
          dietaryNotes: 'No cilantro',
        },
        children: [
          {
            fullName: 'Theo Choi',
            dietaryNotes: 'Dairy allergy',
          },
          { fullName: 'Mina Choi' },
        ],
        addressLine1: '742 Evergreen Terrace',
        city: 'Portland',
        state: 'OR',
        zipCode: '97205',
        country: 'US',
      }),
    });

    const res = await submitPublicAddress(req);
    expect(res.status).toBe(200);

    const created = await prisma.invitationCode.findFirst({
      where: { email: 'maya@example.com' },
      include: { members: { orderBy: [{ displayOrder: 'asc' }] } },
    });

    expect(created).not.toBeNull();
    expect(created?.partyTags).toContain('address-collection');
    expect(created?.plusOneAllocations).toBe(3);
    expect(created?.members).toHaveLength(4);
    expect(created?.members.map((m) => `${m.role}:${m.fullName}`)).toEqual([
      'PRIMARY:Maya Lin',
      'PARTNER:Daniel Choi',
      'CHILD:Theo Choi',
      'CHILD:Mina Choi',
    ]);
    expect(created?.members[1]?.email).toBe('daniel@example.com');
    expect(created?.members[1]?.phone).toBe('+15550301');
    expect(created?.members[2]?.dietaryNotes).toBe('Dairy allergy');
  });

  it(
    'enforces HouseholdMember <-> plusOneAllocations parity across parity backfill SQL, create, update, updateBatch, importBatch, and projectHouseholdScalarsInTx',
    async () => {
      const table = await prisma.seatingTable.create({
        data: { name: 'Table Willow', capacity: 10 },
      });

      // 1. Seed a drifted invitation with 1 PRIMARY member but plusOneAllocations = 2
      const drifted = await prisma.invitationCode.create({
        data: {
          code: 'DRIFT001',
          guestName: 'Sofia Alvarez',
          plusOneAllocations: 2,
          plusOneFirstName: 'Mateo',
          plusOneLastName: 'Alvarez',
          tableId: table.id,
          seatNumber: 4,
          plusOneSeatNumbers: [5, 6],
          members: {
            create: [
              {
                fullName: 'Sofia Alvarez',
                firstName: 'Sofia',
                lastName: 'Alvarez',
                role: 'PRIMARY',
                displayOrder: 0,
                seatNumber: 4,
              },
            ],
          },
        },
      });

      const paritySqlPath = path.join(
        process.cwd(),
        'prisma/migrations/20261201000000_backfill_household_roster_parity/migration.sql'
      );
      const parityStatements = readFileSync(paritySqlPath, 'utf8')
        .split(/;\s*\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      for (let pass = 0; pass < 2; pass += 1) {
        for (const stmt of parityStatements) {
          await prisma.$executeRawUnsafe(`${stmt};`);
        }
      }

      const backfilledMembers = await prisma.householdMember.findMany({
        where: { invitationCodeId: drifted.id },
        orderBy: [{ displayOrder: 'asc' }],
      });
      expect(backfilledMembers).toHaveLength(3);
      expect(backfilledMembers.map((m) => `${m.role}:${m.fullName}:${m.seatNumber}`)).toEqual([
        'PRIMARY:Sofia Alvarez:4',
        'PARTNER:Mateo Alvarez:5',
        `PLUS_ONE:${OPEN_PLUS_ONE_PLACEHOLDER}:6`,
      ]);

      // 2. Direct projectHouseholdScalarsInTx verification after adding a named child member
      await prisma.$transaction(async (tx) => {
        await tx.householdMember.create({
          data: {
            invitationCodeId: drifted.id,
            fullName: 'Lucia Alvarez',
            firstName: 'Lucia',
            lastName: 'Alvarez',
            role: 'CHILD',
            displayOrder: 3,
            seatNumber: 7,
          },
        });
        await projectHouseholdScalarsInTx(tx as any, drifted.id);
      });

      const projected = await prisma.invitationCode.findUniqueOrThrow({
        where: { id: drifted.id },
        include: { members: { orderBy: [{ displayOrder: 'asc' }] } },
      });
      expect(projected.members).toHaveLength(4);
      expect(projected.plusOneAllocations).toBe(3);
      expect(projected.plusOneFirstName).toBe('Mateo');
      expect(projected.plusOneLastName).toBe('Alvarez');
      expect(projected.seatNumber).toBe(4);
      expect(projected.plusOneSeatNumbers).toEqual([5, 6, 7]);
      expect((projected.extraFields as Record<string, unknown>)?.plusOneNames).toEqual([
        'Mateo Alvarez',
        'Lucia Alvarez',
      ]);

      // 3. Service create, update, updateBatch, and importBatch parity
      const createdViaService = await invitationAdminService.create({
        code: 'CREATE01',
        guestName: 'Liam Chen',
        members: [
          { id: '', fullName: 'Liam Chen', role: 'PRIMARY', tags: [], displayOrder: 0 },
          { id: '', fullName: 'Mei Chen', role: 'PARTNER', tags: [], displayOrder: 1 },
          { id: '', fullName: OPEN_PLUS_ONE_PLACEHOLDER, role: 'PLUS_ONE', tags: [], displayOrder: 2 },
        ],
      });
      expect(createdViaService.plusOneAllocations).toBe(2);
      expect(createdViaService.members).toHaveLength(3);

      const updatedViaService = await invitationAdminService.update(createdViaService.id, {
        members: [
          {
            id: createdViaService.members![0]!.id,
            fullName: 'Liam Chen',
            role: 'PRIMARY',
            tags: [],
            displayOrder: 0,
          },
          {
            id: createdViaService.members![1]!.id,
            fullName: 'Mei Chen',
            role: 'PARTNER',
            tags: [],
            displayOrder: 1,
          },
        ],
      });
      expect(updatedViaService.plusOneAllocations).toBe(1);
      expect(updatedViaService.members).toHaveLength(2);

      await invitationAdminService.updateBatch([createdViaService.id], {
        plusOneAllocations: 2,
      });
      const afterBatch = await prisma.invitationCode.findUniqueOrThrow({
        where: { id: createdViaService.id },
        include: { members: { orderBy: [{ displayOrder: 'asc' }] } },
      });
      expect(afterBatch.plusOneAllocations).toBe(2);
      expect(afterBatch.members).toHaveLength(3);

      const imported = await invitationAdminService.importBatch([
        {
          code: 'IMPGRP01',
          guestName: 'Noah Patel',
          householdName: 'Patel Household',
          members: [
            { fullName: 'Noah Patel', role: 'PRIMARY' },
            { fullName: 'Priya Patel', role: 'PARTNER' },
          ],
        },
      ]);
      expect(imported.imported).toBe(1);
      const importedRow = await prisma.invitationCode.findFirstOrThrow({
        where: { code: 'IMPGRP01' },
        include: { members: true },
      });
      expect(importedRow.plusOneAllocations).toBe(1);
      expect(importedRow.members).toHaveLength(2);
    },
    30000
  );

  it('merges duplicate and separate household invitations without SubEventMemberRsvp cascade loss, remaps colliding chairs, clears cross-table seats, and resyncs catering summaries', async () => {
    const winningTable = await prisma.seatingTable.create({
      data: { name: 'Table Cedar', capacity: 6 },
    });
    const otherTable = await prisma.seatingTable.create({
      data: { name: 'Table Birch', capacity: 6 },
    });

    // Occupy chair #2 on winningTable with an unrelated bystander so chair #1 collision remaps to chair #3
    await prisma.invitationCode.create({
      data: {
        code: 'BYSTAND1',
        guestName: 'Bystander Guest',
        tableId: winningTable.id,
        seatNumber: 2,
        members: {
          create: [
            {
              fullName: 'Bystander Guest',
              firstName: 'Bystander',
              lastName: 'Guest',
              role: 'PRIMARY',
              displayOrder: 0,
              seatNumber: 2,
            },
          ],
        },
      },
    });

    const dinner = await prisma.subEvent.create({
      data: {
        title: 'Plated Gala',
        location: 'Conservatory',
        isPrivate: false,
        mealOptions: [
          { id: 'opt-duck', label: 'Crispy Duck Confit', dietaryTags: ['gluten-free'] },
          { id: 'opt-gnocchi', label: 'Truffle Gnocchi', dietaryTags: ['vegetarian'] },
          { id: 'opt-kids', label: 'Kids Chicken Tenders', dietaryTags: ['kids'] },
        ],
      },
    });

    const primaryInv = await prisma.invitationCode.create({
      data: {
        code: 'PRIMARY1',
        guestName: 'Marcus Vance',
        householdName: 'Vance Household',
        tableId: winningTable.id,
        seatNumber: 1,
        used: true,
        members: {
          create: [
            {
              fullName: 'Marcus Vance',
              firstName: 'Marcus',
              lastName: 'Vance',
              role: 'PRIMARY',
              displayOrder: 0,
              seatNumber: 1,
            },
          ],
        },
      },
      include: { members: true },
    });

    // Secondary 1: Partner on the SAME winningTable with colliding chair #1 and her own SubEventMemberRsvp
    const partnerInv = await prisma.invitationCode.create({
      data: {
        code: 'PARTNER2',
        guestName: 'Elena Vance',
        tableId: winningTable.id,
        seatNumber: 1,
        used: true,
        members: {
          create: [
            {
              fullName: 'Elena Vance',
              firstName: 'Elena',
              lastName: 'Vance',
              role: 'PRIMARY',
              displayOrder: 0,
              seatNumber: 1,
              dietaryNotes: 'Vegetarian',
            },
          ],
        },
      },
      include: { members: true },
    });

    // Secondary 2: Duplicate record for Marcus + a Child sitting at a DIFFERENT table (cross-table seat must clear)
    const dupAndChildInv = await prisma.invitationCode.create({
      data: {
        code: 'DUPCHLD3',
        guestName: 'Marcus Vance',
        plusOneAllocations: 1,
        tableId: otherTable.id,
        seatNumber: 4,
        plusOneSeatNumbers: [5],
        used: true,
        members: {
          create: [
            {
              fullName: 'Marcus Vance',
              firstName: 'Marcus',
              lastName: 'Vance',
              role: 'PRIMARY',
              displayOrder: 0,
              seatNumber: 4,
            },
            {
              fullName: 'Leo Vance',
              firstName: 'Leo',
              lastName: 'Vance',
              role: 'CHILD',
              tags: ['kids'],
              displayOrder: 1,
              seatNumber: 5,
            },
          ],
        },
      },
      include: { members: { orderBy: [{ displayOrder: 'asc' }] } },
    });

    const marcusPrimaryMember = primaryInv.members[0]!;
    const elenaSourceMember = partnerInv.members[0]!;
    const marcusDupMember = dupAndChildInv.members[0]!;
    const leoChildMember = dupAndChildInv.members[1]!;

    await prisma.subEventRsvp.create({
      data: {
        invitationCodeId: primaryInv.id,
        subEventId: dinner.id,
        status: 'attending',
        plusOneCount: 0,
        mealSelections: ['opt-duck'],
        memberRsvps: {
          create: [
            {
              householdMemberId: marcusPrimaryMember.id,
              status: 'attending',
              mealOptionId: 'opt-duck',
            },
          ],
        },
      },
    });

    await prisma.subEventRsvp.create({
      data: {
        invitationCodeId: partnerInv.id,
        subEventId: dinner.id,
        status: 'attending',
        plusOneCount: 0,
        mealSelections: ['opt-gnocchi'],
        memberRsvps: {
          create: [
            {
              householdMemberId: elenaSourceMember.id,
              status: 'attending',
              mealOptionId: 'opt-gnocchi',
              dietaryNotes: 'No mushrooms',
            },
          ],
        },
      },
    });

    await prisma.subEventRsvp.create({
      data: {
        invitationCodeId: dupAndChildInv.id,
        subEventId: dinner.id,
        status: 'attending',
        plusOneCount: 1,
        mealSelections: ['opt-duck', 'opt-kids'],
        memberRsvps: {
          create: [
            {
              householdMemberId: marcusDupMember.id,
              status: 'attending',
              mealOptionId: 'opt-duck',
            },
            {
              householdMemberId: leoChildMember.id,
              status: 'attending',
              mealOptionId: 'opt-kids',
            },
          ],
        },
      },
    });

    const resolutions = [
      { sourceMemberId: elenaSourceMember.id, action: 'keep' as const, role: 'PARTNER' as const },
      {
        sourceMemberId: marcusDupMember.id,
        action: 'pair' as const,
        targetMemberId: marcusPrimaryMember.id,
      },
      { sourceMemberId: leoChildMember.id, action: 'keep' as const, role: 'CHILD' as const },
    ];

    const dryRun = await invitationAdminService.previewMergeDuplicates(
      primaryInv.id,
      [partnerInv.id, dupAndChildInv.id],
      { memberResolutions: resolutions, targetTableId: winningTable.id }
    );
    const elenaPreview = dryRun.members.find((m) => m.id === elenaSourceMember.id);
    const leoPreview = dryRun.members.find((m) => m.id === leoChildMember.id);
    expect(elenaPreview?.seatRemapped).toBe(true);
    expect(elenaPreview?.resolvedSeatNumber).toBe(3); // Chair #1 taken by Marcus, Chair #2 taken by Bystander -> Chair #3!
    expect(leoPreview?.crossTableCleared).toBe(true);
    expect(leoPreview?.resolvedSeatNumber).toBeNull();

    const mergeResult = await invitationAdminService.mergeDuplicates(
      primaryInv.id,
      [partnerInv.id, dupAndChildInv.id],
      { memberResolutions: resolutions, targetTableId: winningTable.id }
    );
    expect(mergeResult.mergedCount).toBe(2);

    const unified = await prisma.invitationCode.findUniqueOrThrow({
      where: { id: primaryInv.id },
      include: {
        members: { orderBy: [{ displayOrder: 'asc' }] },
        subEventRsvps: { include: { memberRsvps: true } },
      },
    });

    // 3 unified members: Marcus (PRIMARY, Chair #1), Elena (PARTNER, Chair #3), Leo (CHILD, null cross-table cleared)
    expect(unified.members).toHaveLength(3);
    expect(unified.plusOneAllocations).toBe(2);
    expect(unified.members.map((m) => `${m.role}:${m.fullName}:${m.seatNumber}`)).toEqual([
      'PRIMARY:Marcus Vance:1',
      'PARTNER:Elena Vance:3',
      'CHILD:Leo Vance:null',
    ]);

    // All 3 per-member RSVPs survived repointing onto the winning SubEventRsvp with zero cascade loss
    expect(unified.subEventRsvps).toHaveLength(1);
    const survivingMemberRsvps = unified.subEventRsvps[0]!.memberRsvps;
    expect(survivingMemberRsvps).toHaveLength(3);
    expect(survivingMemberRsvps.map((mr) => mr.mealOptionId).sort()).toEqual([
      'opt-duck',
      'opt-gnocchi',
      'opt-kids',
    ]);

    // resyncInvitationCodesByIds updated extraFields mealSelections & catering summary
    const extra = unified.extraFields as Record<string, unknown>;
    expect(extra.attendanceStatus).toBe('attending');
    expect(extra.mealSummary).toEqual(expect.stringContaining('Truffle Gnocchi'));
    expect(extra.mealSummary).toEqual(expect.stringContaining('Kids Chicken Tenders'));

    const summary = await subEventService.getRsvpSummary();
    const galaSummary = summary.subEvents.find((s) => s.subEventId === dinner.id);
    expect(galaSummary?.attendingHeadcount).toBe(3);
    expect(galaSummary?.mealCounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ optionId: 'opt-duck', count: 1 }),
        expect.objectContaining({ optionId: 'opt-gnocchi', count: 1 }),
        expect.objectContaining({ optionId: 'opt-kids', count: 1 }),
      ])
    );
  });

  it('promotes paired guest into Open Plus-One Slot, drops extra seats, resolves split per-event RSVPs, preserves atomic address/contact source, and prunes orphaned rsvpDraft IDs', async () => {
    const ceremony = await prisma.subEvent.create({
      data: {
        title: 'Wedding Ceremony',
        startTime: new Date('2026-08-20T15:00:00.000Z'),
        isPrivate: true,
        mealOptions: [
          { id: 'meal-chicken', label: 'Herb Chicken' },
          { id: 'meal-salmon', label: 'Roasted Salmon' },
        ],
      },
    });
    const reception = await prisma.subEvent.create({
      data: {
        title: 'Evening Reception',
        startTime: new Date('2026-08-20T19:00:00.000Z'),
        isPrivate: true,
        mealOptions: [
          { id: 'meal-risotto', label: 'Wild Risotto' },
          { id: 'meal-salmon', label: 'Roasted Salmon' },
        ],
      },
    });

    const primaryInv = await prisma.invitationCode.create({
      data: {
        code: 'DAVIS2026',
        guestName: 'Jessica Davis',
        email: 'jessica.davis@example.com',
        householdName: 'Davis Household',
        addressLine1: '123 Oak St',
        addressLine2: null,
        city: 'Toronto',
        state: 'ON',
        zipCode: 'M5V 1A1',
        country: null,
        plusOneAllocations: 2,
        used: true,
        extraFields: {
          rsvpDraft: {
            updatedAt: '2026-07-01T10:00:00.000Z',
            partyMembers: [
              { id: 'placeholder-will-update', fullName: 'Jessica Davis' },
            ],
          },
        },
      },
    });
    const secondaryInv = await prisma.invitationCode.create({
      data: {
        code: 'RIVERA2026',
        guestName: 'Alex Rivera',
        email: 'alex.rivera@example.com',
        householdName: 'Rivera Household',
        addressLine1: '456 Maple Ave',
        addressLine2: 'Apt 4B',
        city: 'Toronto',
        state: 'ON',
        zipCode: 'M5V 2T6',
        country: 'Canada',
        plusOneAllocations: 1,
        used: true,
        extraFields: {
          rsvpDraft: {
            updatedAt: '2026-07-02T10:00:00.000Z',
            partyMembers: [{ id: 'sec-draft-orphan', fullName: 'Alex Rivera' }],
          },
        },
      },
    });

    const jessicaMember = await prisma.householdMember.create({
      data: {
        invitationCodeId: primaryInv.id,
        fullName: 'Jessica Davis',
        firstName: 'Jessica',
        lastName: 'Davis',
        role: 'PRIMARY',
        email: 'jessica.davis@example.com',
        displayOrder: 0,
      },
    });
    const openSlotMember = await prisma.householdMember.create({
      data: {
        invitationCodeId: primaryInv.id,
        fullName: 'Open Plus-One Slot',
        role: 'PLUS_ONE',
        displayOrder: 1,
      },
    });
    const extraSlotToDrop = await prisma.householdMember.create({
      data: {
        invitationCodeId: primaryInv.id,
        fullName: 'Open Plus-One Slot',
        role: 'PLUS_ONE',
        displayOrder: 2,
      },
    });

    // Attach rsvpDraft referencing both surviving and soon-to-be-dropped member IDs
    await prisma.invitationCode.update({
      where: { id: primaryInv.id },
      data: {
        extraFields: {
          rsvpDraft: {
            updatedAt: '2026-07-01T10:00:00.000Z',
            partyMembers: [
              { id: jessicaMember.id, fullName: 'Jessica Davis' },
              { id: extraSlotToDrop.id, fullName: 'Extra Dropped Slot' },
            ],
            events: {
              [ceremony.id]: {
                memberRsvps: [
                  { householdMemberId: jessicaMember.id, status: 'attending' },
                  { householdMemberId: extraSlotToDrop.id, status: 'declined' },
                ],
              },
            },
          },
        },
      },
    });

    const alexMember = await prisma.householdMember.create({
      data: {
        invitationCodeId: secondaryInv.id,
        fullName: 'Alex Rivera',
        firstName: 'Alex',
        lastName: 'Rivera',
        role: 'PRIMARY',
        email: 'alex.rivera@example.com',
        displayOrder: 0,
      },
    });
    const secExtraToDrop = await prisma.householdMember.create({
      data: {
        invitationCodeId: secondaryInv.id,
        fullName: 'Open Plus-One Slot',
        role: 'PLUS_ONE',
        displayOrder: 1,
      },
    });

    // Conflicting per-event RSVPs between openSlotMember and alexMember
    await prisma.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: primaryInv.id,
        status: 'attending',
        plusOneCount: 1,
        memberRsvps: {
          create: [
            { householdMemberId: jessicaMember.id, status: 'attending', mealOptionId: 'meal-salmon' },
            { householdMemberId: openSlotMember.id, status: 'attending', mealOptionId: 'meal-salmon' },
          ],
        },
      },
    });
    await prisma.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: secondaryInv.id,
        status: 'attending',
        plusOneCount: 0,
        memberRsvps: {
          create: [
            { householdMemberId: alexMember.id, status: 'attending', mealOptionId: 'meal-chicken' },
          ],
        },
      },
    });
    await prisma.subEventRsvp.create({
      data: {
        subEventId: reception.id,
        invitationCodeId: primaryInv.id,
        status: 'attending',
        plusOneCount: 1,
        memberRsvps: {
          create: [
            { householdMemberId: jessicaMember.id, status: 'attending', mealOptionId: 'meal-salmon' },
            { householdMemberId: openSlotMember.id, status: 'attending', mealOptionId: 'meal-salmon' },
          ],
        },
      },
    });
    await prisma.subEventRsvp.create({
      data: {
        subEventId: reception.id,
        invitationCodeId: secondaryInv.id,
        status: 'attending',
        plusOneCount: 0,
        memberRsvps: {
          create: [
            { householdMemberId: alexMember.id, status: 'attending', mealOptionId: 'meal-risotto' },
          ],
        },
      },
    });

    // Merge: pair Alex into openSlotMember with split per-event winners (Ceremony -> Alex, Reception -> Primary),
    // drop both extra slots, and select Alex's atomic address block + Jessica's contact email.
    await invitationAdminService.mergeDuplicates(primaryInv.id, [secondaryInv.id], {
      addressSourceId: secondaryInv.id,
      contactSourceId: primaryInv.id,
      memberResolutions: [
        { sourceMemberId: extraSlotToDrop.id, action: 'drop' },
        {
          sourceMemberId: alexMember.id,
          action: 'pair',
          targetMemberId: openSlotMember.id,
          rsvpWinners: {
            [ceremony.id]: alexMember.id,
            [reception.id]: openSlotMember.id,
          },
        },
        { sourceMemberId: secExtraToDrop.id, action: 'drop' },
      ],
    });

    const unified = await prisma.invitationCode.findUniqueOrThrow({
      where: { id: primaryInv.id },
      include: {
        members: { orderBy: { displayOrder: 'asc' } },
        subEventRsvps: { include: { memberRsvps: true } },
      },
    });

    // 1. Placeholder promotion + dropped seats removed
    expect(unified.members).toHaveLength(2);
    expect(unified.plusOneAllocations).toBe(1);
    expect(unified.plusOneFirstName).toBe('Alex');
    expect(unified.plusOneLastName).toBe('Rivera');
    expect(unified.members[1]).toMatchObject({
      id: openSlotMember.id,
      fullName: 'Alex Rivera',
      firstName: 'Alex',
      lastName: 'Rivera',
      role: 'PARTNER',
    });

    // 2. Per-event split winners persisted accurately
    const ceremonyRsvp = unified.subEventRsvps.find((r) => r.subEventId === ceremony.id)!;
    const receptionRsvp = unified.subEventRsvps.find((r) => r.subEventId === reception.id)!;
    expect(
      ceremonyRsvp.memberRsvps.find((mr) => mr.householdMemberId === openSlotMember.id)?.mealOptionId
    ).toBe('meal-chicken');
    expect(
      receptionRsvp.memberRsvps.find((mr) => mr.householdMemberId === openSlotMember.id)?.mealOptionId
    ).toBe('meal-salmon');

    // 3. Meal attribution uses promoted companion name
    const extra = unified.extraFields as Record<string, unknown>;
    expect(String(extra.mealSummary)).toContain('Alex Rivera: Herb Chicken');
    expect(String(extra.mealSummary)).toContain('Alex Rivera: Roasted Salmon');

    // 4. Atomic address block & contact email
    expect(unified).toMatchObject({
      email: 'jessica.davis@example.com',
      addressLine1: '456 Maple Ave',
      addressLine2: 'Apt 4B',
      city: 'Toronto',
      state: 'ON',
      zipCode: 'M5V 2T6',
      country: 'Canada',
    });

    // 5. Orphaned rsvpDraft member IDs pruned cleanly
    const prunedDraft = extra.rsvpDraft as {
      partyMembers?: Array<{ id: string }>;
      events?: Record<string, { memberRsvps?: Array<{ householdMemberId: string }> }>;
    };
    expect(prunedDraft?.partyMembers?.map((m) => m.id)).toEqual([jessicaMember.id]);
    expect(
      prunedDraft?.events?.[ceremony.id]?.memberRsvps?.map((mr) => mr.householdMemberId)
    ).toEqual([jessicaMember.id]);
  });
});
