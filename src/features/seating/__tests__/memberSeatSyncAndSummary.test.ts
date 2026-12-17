import {
  computeTableMealCounts,
  getGuestsHeadcount,
  getSeatingPartyDisplaySummary,
  resolveDetailedSeatAssignments,
  SeatingTableAdminService,
} from '@/features/seating';
import {
  getHouseholdSeatingProgress,
  syncGuestMemberSeatNumbers,
} from '../utils/seatingHelpers';
import { seatingReducer, initialSeatingState } from '../hooks/useSeatingState';
import type { InvitationCodeDTO } from '@/features/registry';
import type { SeatingTableDTO } from '@/features/seating';

jest.mock('@/lib/prisma', () => ({
  prisma: {
    invitationCode: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
    },
    seatingTable: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    householdMember: {
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock('@/lib/audit', () => ({
  logAdminAction: jest.fn().mockResolvedValue(undefined),
  createVersionSnapshot: jest.fn().mockResolvedValue(undefined),
  createAuditSnapshot: jest.fn().mockResolvedValue(undefined),
  createBatchAuditSnapshots: jest.fn().mockResolvedValue(undefined),
}));

import { prisma } from '@/lib/prisma';
import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';

const mockedPrisma = prisma as unknown as {
  invitationCode: {
    findUnique: jest.Mock;
    findMany: jest.Mock;
    update: jest.Mock;
  };
  seatingTable: {
    findUnique: jest.Mock;
    findMany: jest.Mock;
  };
  householdMember: {
    update: jest.Mock;
    updateMany: jest.Mock;
  };
  $transaction: jest.Mock;
};

describe('Member seat synchronization, split-household summaries, and atomic swaps', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const makeSplitHousehold = (): InvitationCodeDTO =>
    ({
      id: 'inv-split',
      code: 'PATEL01',
      guestName: 'Rohan Patel',
      householdName: 'Patel Family',
      tableId: null,
      seatNumber: null,
      plusOneSeatNumbers: [],
      plusOneAllocations: 2,
      used: true,
      isSample: false,
      partyTags: [],
      dietaryNotes: null,
      extraFields: { attending: true },
      members: [
        {
          id: 'mem-rohan',
          fullName: 'Rohan Patel',
          role: 'PRIMARY',
          displayOrder: 0,
          dietaryNotes: 'Gluten free',
          tags: [],
          seatNumber: null,
        },
        {
          id: 'mem-maya',
          fullName: 'Maya Patel',
          role: 'PARTNER',
          displayOrder: 1,
          dietaryNotes: 'Peanut allergy, dairy-free',
          tags: [],
          seatNumber: null,
        },
        {
          id: 'mem-aarav',
          fullName: 'Aarav Patel',
          role: 'CHILD',
          displayOrder: 2,
          dietaryNotes: null,
          tags: ['Kids meal'],
          seatNumber: null,
        },
      ],
      subEventRsvps: [
        {
          id: 'rsvp-1',
          subEventId: 'ev-reception',
          status: 'attending',
          memberRsvps: [
            { householdMemberId: 'mem-rohan', status: 'declined' },
            { householdMemberId: 'mem-maya', status: 'attending' },
            { householdMemberId: 'mem-aarav', status: 'attending' },
          ],
        },
      ],
    }) as unknown as InvitationCodeDTO;

  it('derives split-household lead name omitting declined primary host and aggregates attending member dietary badges', () => {
    const splitGuest = makeSplitHousehold();
    const summary = getSeatingPartyDisplaySummary(splitGuest);

    expect(summary.leadName).toBe('Maya Patel');
    expect(summary.companionNames).toEqual(['Aarav Patel']);
    const shortLabels = summary.dietaryBadges.map((b) => b.shortLabel);
    expect(shortLabels).toContain('NF');
    expect(shortLabels).toContain('DF');
    expect(shortLabels).toContain('KIDS');
    // Declined primary host's GF note should not pollute attending badges
    expect(shortLabels).not.toContain('GF');
  });

  it('syncGuestMemberSeatNumbers keeps attending members synced and clears declined or unassigned members', () => {
    const splitGuest = makeSplitHousehold();
    const seated = syncGuestMemberSeatNumbers(splitGuest, 'tbl-1', 3, [5]);

    expect(seated.members?.map((m) => [m.id, m.seatNumber])).toEqual([
      ['mem-rohan', null],
      ['mem-maya', 3],
      ['mem-aarav', 5],
    ]);

    const resolved = resolveDetailedSeatAssignments([seated], 8);
    expect(resolved.get(3)?.attendeeName).toBe('Maya Patel');
    expect(resolved.get(5)?.attendeeName).toBe('Aarav Patel');

    const unassigned = syncGuestMemberSeatNumbers(seated, null, null, []);
    expect(unassigned.members?.every((m) => m.seatNumber === null)).toBe(true);
  });

  it('keeps guest.members[].seatNumber synchronized in seatingReducer across moves, swaps, batch transfers, Undo, and table capacity repacks', () => {
    const couple: InvitationCodeDTO = {
      id: 'g-couple',
      code: 'CPL1',
      guestName: 'Elena Rostova',
      tableId: 'tbl-1',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      plusOneAllocations: 1,
      used: true,
      isSample: false,
      partyTags: [],
      extraFields: { attending: true },
      members: [
        { id: 'm-1', fullName: 'Elena Rostova', role: 'PRIMARY', displayOrder: 0, seatNumber: 1, tags: [] },
        { id: 'm-2', fullName: 'Claire Bennett', role: 'PARTNER', displayOrder: 1, seatNumber: 2, tags: [] },
      ],
    } as unknown as InvitationCodeDTO;

    const solo: InvitationCodeDTO = {
      id: 'g-solo',
      code: 'SOLO1',
      guestName: 'Marcus Cole',
      tableId: 'tbl-1',
      seatNumber: 5,
      plusOneSeatNumbers: [],
      plusOneAllocations: 0,
      used: true,
      isSample: false,
      partyTags: [],
      extraFields: { attending: true },
      members: [
        { id: 'm-3', fullName: 'Marcus Cole', role: 'PRIMARY', displayOrder: 0, seatNumber: 5, tags: [] },
      ],
    } as unknown as InvitationCodeDTO;

    const table1: SeatingTableDTO = {
      id: 'tbl-1',
      name: 'Table 1',
      shape: 'round',
      capacity: 8,
      x: 100,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      isSample: false,
      invitationCodes: [couple, solo],
    };

    let state = {
      ...initialSeatingState,
      tables: [table1],
      guests: [couple, solo],
    };

    // 1. Optimistic single-guest move from Seat 1 to Seat 3 updates members[].seatNumber immediately
    state = seatingReducer(state, {
      type: 'ASSIGN_GUEST_OPTIMISTIC',
      payload: { guestId: 'g-couple', tableId: 'tbl-1', seatNumber: 3, plusOneSeatNumbers: [4] },
    });
    const movedCouple = state.guests.find((g) => g.id === 'g-couple')!;
    expect(movedCouple.members?.map((m) => m.seatNumber)).toEqual([3, 4]);

    // 2. Confirm atomic swap merging displacedGuests updates both guests' members[].seatNumber
    state = seatingReducer(state, {
      type: 'CONFIRM_ASSIGN_GUEST',
      payload: {
        ...movedCouple,
        id: 'g-couple',
        tableId: 'tbl-1',
        seatNumber: 3,
        plusOneSeatNumbers: [5],
        displacedGuests: [
          {
            ...solo,
            id: 'g-solo',
            tableId: 'tbl-1',
            seatNumber: 4,
            plusOneSeatNumbers: [],
          },
        ],
      },
    });
    expect(state.guests.find((g) => g.id === 'g-couple')!.members?.map((m) => m.seatNumber)).toEqual([3, 5]);
    expect(state.guests.find((g) => g.id === 'g-solo')!.members?.map((m) => m.seatNumber)).toEqual([4]);

    // 3. Table capacity shrink repack (8 -> 3) updates members[].seatNumber without leaving stale seat 5
    state = seatingReducer(state, {
      type: 'UPDATE_TABLE',
      payload: { ...table1, capacity: 3 },
    });
    const repackedCouple = state.guests.find((g) => g.id === 'g-couple')!;
    expect(repackedCouple.seatNumber).toBeLessThanOrEqual(3);
    expect(repackedCouple.members?.every((m) => m.seatNumber == null || m.seatNumber <= 3)).toBe(true);

    // 4. Batch unassign clears members[].seatNumber, and Undo restores them
    const preUnassignCouple = state.guests.find((g) => g.id === 'g-couple')!;
    const expectedRestoredSeats = [
      preUnassignCouple.seatNumber,
      ...(preUnassignCouple.plusOneSeatNumbers ?? []),
    ];
    state = seatingReducer(state, {
      type: 'ASSIGN_BATCH_OPTIMISTIC',
      payload: {
        updates: [
          {
            invitationCodeId: 'g-couple',
            tableId: null,
            seatNumber: null,
            plusOneSeatNumbers: [],
          },
        ],
        snapshotLabel: 'Clear Table 1',
      },
    });
    expect(
      state.guests.find((g) => g.id === 'g-couple')!.members?.every((m) => m.seatNumber === null)
    ).toBe(true);

    state = seatingReducer(state, {
      type: 'APPLY_UNDO_OPTIMISTIC',
    });
    expect(state.guests.find((g) => g.id === 'g-couple')!.members?.map((m) => m.seatNumber)).toEqual(
      expectedRestoredSeats
    );
  });

  it('SeatingTableAdminService.assignSeat performs atomic cross-household chair swap and updates HouseholdMember.seatNumber', async () => {
    const coupleRecord = {
      id: 'g-couple',
      code: 'CPL1',
      guestName: 'Elena Rostova',
      tableId: 'tbl-1',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      plusOneAllocations: 1,
      used: true,
      isSample: false,
      partyTags: [],
      extraFields: { attending: true },
      members: [
        { id: 'm-1', fullName: 'Elena Rostova', role: 'PRIMARY', displayOrder: 0, seatNumber: 1, tags: [] },
        { id: 'm-2', fullName: 'Claire Bennett', role: 'PARTNER', displayOrder: 1, seatNumber: 2, tags: [] },
      ],
      subEventRsvps: [],
    };
    const soloRecord = {
      id: 'g-solo',
      code: 'SOLO1',
      guestName: 'Marcus Cole',
      tableId: 'tbl-1',
      seatNumber: 5,
      plusOneSeatNumbers: [],
      plusOneAllocations: 0,
      used: true,
      isSample: false,
      partyTags: [],
      extraFields: { attending: true },
      members: [
        { id: 'm-3', fullName: 'Marcus Cole', role: 'PRIMARY', displayOrder: 0, seatNumber: 5, tags: [] },
      ],
      subEventRsvps: [],
    };

    const updatedCouple = {
      ...coupleRecord,
      seatNumber: 1,
      plusOneSeatNumbers: [5],
      members: [
        { ...coupleRecord.members[0], seatNumber: 1 },
        { ...coupleRecord.members[1], seatNumber: 5 },
      ],
    };
    const updatedSolo = {
      ...soloRecord,
      seatNumber: 2,
      plusOneSeatNumbers: [],
      members: [{ ...soloRecord.members[0], seatNumber: 2 }],
    };

    const txMock = {
      invitationCode: {
        findUnique: jest.fn().mockResolvedValue(coupleRecord),
        findMany: jest.fn().mockResolvedValue([coupleRecord, soloRecord]),
        update: jest
          .fn()
          .mockResolvedValueOnce(updatedCouple)
          .mockResolvedValueOnce(updatedSolo),
      },
      seatingTable: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'tbl-1',
          name: 'Table 1',
          shape: 'round',
          capacity: 8,
          isSample: false,
          invitationCodes: [coupleRecord, soloRecord],
        }),
      },
      householdMember: {
        findMany: jest.fn().mockResolvedValue([
          { ...coupleRecord.members[0], invitationCodeId: 'g-couple' },
          { ...coupleRecord.members[1], invitationCodeId: 'g-couple' },
          { ...soloRecord.members[0], invitationCodeId: 'g-solo' },
        ]),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      $executeRaw: jest.fn().mockResolvedValue(2),
    };

    mockedPrisma.$transaction.mockImplementation(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock)
    );

    const service = new SeatingTableAdminService();
    const result = await service.assignSeat('g-couple', 'tbl-1', 5, 'Admin', {
      scope: 'attendee',
      memberId: 'm-2',
      companionIndex: 0,
      swapWithSeatNumber: 5,
    });

    // Both Claire (m-2 -> Seat 5) and Marcus (m-3 -> Seat 2) updated in HouseholdMember via bulk SQL
    expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
    expect(result.plusOneSeatNumbers).toEqual([5]);
    expect(result.members?.map((m: { id: string; seatNumber: number | null }) => [m.id, m.seatNumber])).toEqual([
      ['m-1', 1],
      ['m-2', 5],
    ]);
    expect(result.displacedGuests).toHaveLength(1);
    expect(result.displacedGuests?.[0].id).toBe('g-solo');
    expect(result.displacedGuests?.[0].seatNumber).toBe(2);
    expect(result.displacedGuests?.[0].members?.map((m: { id: string; seatNumber: number | null }) => [m.id, m.seatNumber])).toEqual([
      ['m-3', 2],
    ]);
  });

  it('resolves table-scoped seats, headcounts, meal counts, and household seating progress for split households', () => {
    const riveraFamily: InvitationCodeDTO = {
      id: 'g-rivera',
      code: 'RIVERA26',
      guestName: 'The Rivera Family',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      plusOneAllocations: 3,
      members: [
        {
          id: 'm-elena',
          firstName: 'Elena',
          lastName: 'Rivera',
          fullName: 'Elena Rivera',
          role: 'primary',
          displayOrder: 0,
          tableId: 'tbl-4',
          seatNumber: 1,
        },
        {
          id: 'm-mateo',
          firstName: 'Mateo',
          lastName: 'Rivera',
          fullName: 'Mateo Rivera',
          role: 'adult',
          displayOrder: 1,
          tableId: 'tbl-4',
          seatNumber: 2,
        },
        {
          id: 'm-lucas',
          firstName: 'Lucas',
          lastName: 'Rivera',
          fullName: 'Lucas Rivera',
          role: 'child',
          displayOrder: 2,
          tableId: 'tbl-kids',
          seatNumber: 3,
        },
        {
          id: 'm-sofia',
          firstName: 'Sofia',
          lastName: 'Rivera',
          fullName: 'Sofia Rivera',
          role: 'child',
          displayOrder: 3,
          tableId: null,
          seatNumber: null,
        },
      ],
      subEventRsvps: [
        {
          id: 'rsvp-riv',
          subEventId: 'se-rec',
          status: 'attending',
          plusOneCount: 3,
          memberRsvps: [
            { householdMemberId: 'm-elena', status: 'attending', mealOptionId: 'salmon' },
            { householdMemberId: 'm-mateo', status: 'attending', mealOptionId: 'steak' },
            { householdMemberId: 'm-lucas', status: 'attending', mealOptionId: 'kids-pasta' },
            { householdMemberId: 'm-sofia', status: 'attending', mealOptionId: 'kids-pasta' },
          ],
          subEvent: {
            id: 'se-rec',
            title: 'Reception',
            mealOptions: [
              { id: 'salmon', label: 'Herb Salmon' },
              { id: 'steak', label: 'Filet Mignon' },
              { id: 'kids-pasta', label: 'Kids Pasta' },
            ],
          },
        },
      ],
    } as unknown as InvitationCodeDTO;

    const progress = getHouseholdSeatingProgress(riveraFamily);
    expect(progress.totalCount).toBe(4);
    expect(progress.seatedCount).toBe(3);
    expect(progress.unseatedCount).toBe(1);
    expect(progress.isPartiallySeated).toBe(true);
    expect(progress.isFullySeated).toBe(false);
    expect(progress.seatedTableIds).toEqual(['tbl-4', 'tbl-kids']);

    // Table 4 only seats Elena and Mateo (2 chairs), while preserving full partySize = 4
    expect(getGuestsHeadcount([riveraFamily], 'tbl-4')).toBe(2);
    const tbl4Seats = resolveDetailedSeatAssignments([riveraFamily], 8, 'tbl-4');
    expect(tbl4Seats.size).toBe(2);
    expect(tbl4Seats.get(1)?.attendeeName).toBe('Elena Rivera');
    expect(tbl4Seats.get(1)?.partySize).toBe(4);
    expect(tbl4Seats.get(2)?.attendeeName).toBe('Mateo Rivera');

    // Kids Table only seats Lucas (1 chair at Seat 3)
    expect(getGuestsHeadcount([riveraFamily], 'tbl-kids')).toBe(1);
    const kidsSeats = resolveDetailedSeatAssignments([riveraFamily], 6, 'tbl-kids');
    expect(kidsSeats.size).toBe(1);
    expect(kidsSeats.get(3)?.attendeeName).toBe('Lucas Rivera');
    expect(kidsSeats.get(3)?.partySize).toBe(4);

    // Table-scoped meal counts avoid double-counting across tables
    const tbl4Meals = computeTableMealCounts([riveraFamily], 'tbl-4');
    expect(tbl4Meals.totalAttendees).toBe(2);
    expect(tbl4Meals.mealCounts.map((m) => [m.label, m.count])).toEqual([
      ['Filet Mignon', 1],
      ['Herb Salmon', 1],
    ]);
    const kidsMeals = computeTableMealCounts([riveraFamily], 'tbl-kids');
    expect(kidsMeals.totalAttendees).toBe(1);
    expect(kidsMeals.mealCounts.map((m) => [m.label, m.count])).toEqual([['Kids Pasta', 1]]);
  });

  it('supports cross-table attendee move, single-member unassign, and split-safe DELETE_TABLE in seatingReducer', () => {
    const table4: SeatingTableDTO = {
      id: 'tbl-4',
      name: 'Table 4',
      shape: 'round',
      capacity: 8,
      x: 100,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      isSample: false,
      invitationCodes: [],
    };
    const kidsTable: SeatingTableDTO = {
      id: 'tbl-kids',
      name: 'Kids Table',
      shape: 'round',
      capacity: 6,
      x: 320,
      y: 100,
      width: 110,
      height: 110,
      rotation: 0,
      isSample: false,
      invitationCodes: [],
    };

    const family: InvitationCodeDTO = {
      id: 'g-riv',
      code: 'RIV26',
      guestName: 'Elena Rivera',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2, 3],
      plusOneAllocations: 2,
      members: [
        { id: 'm-elena', firstName: 'Elena', lastName: 'Rivera', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
        { id: 'm-mateo', firstName: 'Mateo', lastName: 'Rivera', fullName: 'Mateo Rivera', role: 'adult', displayOrder: 1, tableId: 'tbl-4', seatNumber: 2 },
        { id: 'm-lucas', firstName: 'Lucas', lastName: 'Rivera', fullName: 'Lucas Rivera', role: 'child', displayOrder: 2, tableId: 'tbl-4', seatNumber: 3 },
      ],
    } as unknown as InvitationCodeDTO;

    let state = {
      ...initialSeatingState,
      tables: [table4, kidsTable],
      guests: [family],
    };

    // 1. Move Lucas only to Kids Table Seat 3 (optimistic member-level update)
    state = seatingReducer(state, {
      type: 'ASSIGN_GUEST_OPTIMISTIC',
      payload: {
        guestId: 'g-riv',
        tableId: 'tbl-4',
        seatNumber: 1,
        plusOneSeatNumbers: [2],
        members: [
          { ...family.members![0], tableId: 'tbl-4', seatNumber: 1 },
          { ...family.members![1], tableId: 'tbl-4', seatNumber: 2 },
          { ...family.members![2], tableId: 'tbl-kids', seatNumber: 3 },
        ],
      },
    });
    const splitGuest = state.guests.find((g) => g.id === 'g-riv')!;
    expect(splitGuest.members?.map((m) => [m.id, m.tableId, m.seatNumber])).toEqual([
      ['m-elena', 'tbl-4', 1],
      ['m-mateo', 'tbl-4', 2],
      ['m-lucas', 'tbl-kids', 3],
    ]);
    // Both tables include the split household in invitationCodes
    expect(state.tables.find((t) => t.id === 'tbl-4')?.invitationCodes?.map((g) => g.id)).toContain('g-riv');
    expect(state.tables.find((t) => t.id === 'tbl-kids')?.invitationCodes?.map((g) => g.id)).toContain('g-riv');

    // 2. Deleting Kids Table only unassigns Lucas while keeping Elena and Mateo at Table 4
    state = seatingReducer(state, {
      type: 'DELETE_TABLE',
      payload: { tableId: 'tbl-kids' },
    });
    const afterDelete = state.guests.find((g) => g.id === 'g-riv')!;
    expect(afterDelete.members?.map((m) => [m.id, m.tableId, m.seatNumber])).toEqual([
      ['m-elena', 'tbl-4', 1],
      ['m-mateo', 'tbl-4', 2],
      ['m-lucas', null, null],
    ]);
    expect(afterDelete.tableId).toBe('tbl-4');

    // 3. Single-member unassign removes Mateo only, keeping Elena at Table 4
    state = seatingReducer(state, {
      type: 'ASSIGN_GUEST_OPTIMISTIC',
      payload: {
        guestId: 'g-riv',
        tableId: 'tbl-4',
        seatNumber: 1,
        plusOneSeatNumbers: [],
        members: [
          { ...family.members![0], tableId: 'tbl-4', seatNumber: 1 },
          { ...family.members![1], tableId: null, seatNumber: null },
          { ...family.members![2], tableId: null, seatNumber: null },
        ],
      },
    });
    const afterSingleUnassign = state.guests.find((g) => g.id === 'g-riv')!;
    expect(afterSingleUnassign.members?.map((m) => [m.id, m.tableId, m.seatNumber])).toEqual([
      ['m-elena', 'tbl-4', 1],
      ['m-mateo', null, null],
      ['m-lucas', null, null],
    ]);
    expect(afterSingleUnassign.tableId).toBe('tbl-4');
  });

  it('moves a single attendee across tables via SeatingTableAdminService.assignSeat while keeping other household members at source table', async () => {
    const familyRecord = {
      id: 'g-riv',
      code: 'RIV26',
      guestName: 'Elena Rivera',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2, 3],
      plusOneAllocations: 2,
      members: [
        { id: 'm-elena', invitationCodeId: 'g-riv', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
        { id: 'm-mateo', invitationCodeId: 'g-riv', fullName: 'Mateo Rivera', role: 'adult', displayOrder: 1, tableId: 'tbl-4', seatNumber: 2 },
        { id: 'm-lucas', invitationCodeId: 'g-riv', fullName: 'Lucas Rivera', role: 'child', displayOrder: 2, tableId: 'tbl-4', seatNumber: 3 },
      ],
      subEventRsvps: [],
    };
    const updatedFamilyRecord = {
      ...familyRecord,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      members: [
        { ...familyRecord.members[0], tableId: 'tbl-4', seatNumber: 1 },
        { ...familyRecord.members[1], tableId: 'tbl-4', seatNumber: 2 },
        { ...familyRecord.members[2], tableId: 'tbl-kids', seatNumber: 2 },
      ],
    };

    const txMock = {
      invitationCode: {
        findUnique: jest.fn().mockResolvedValue(familyRecord),
        findMany: jest.fn().mockResolvedValue([familyRecord]),
        update: jest.fn().mockResolvedValue(updatedFamilyRecord),
      },
      seatingTable: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'tbl-kids',
          name: 'Kids Table',
          shape: 'round',
          capacity: 2,
          isSample: false,
          invitationCodes: [
            {
              id: 'g-other-kid',
              guestName: 'Mia Chen',
              tableId: 'tbl-kids',
              seatNumber: 1,
              plusOneSeatNumbers: [],
              members: [
                { id: 'm-mia', invitationCodeId: 'g-other-kid', fullName: 'Mia Chen', role: 'child', displayOrder: 0, tableId: 'tbl-kids', seatNumber: 1 },
              ],
              subEventRsvps: [],
            },
          ],
          householdMembers: [],
        }),
      },
      householdMember: {
        findMany: jest.fn().mockResolvedValue(familyRecord.members),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };

    mockedPrisma.$transaction.mockImplementation(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock)
    );

    const service = new SeatingTableAdminService();
    const result = await service.assignSeat('g-riv', 'tbl-kids', 2, 'Admin', {
      scope: 'attendee',
      memberId: 'm-lucas',
    });

    // Kids Table only had 1 open seat (capacity 2, 1 seated), which is enough for 1 attendee
    expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
    expect(result.tableId).toBe('tbl-4');
    expect(result.plusOneSeatNumbers).toEqual([2]);
    expect(
      result.members?.map((m: { id: string; tableId?: string | null; seatNumber: number | null }) => [
        m.id,
        m.tableId,
        m.seatNumber,
      ])
    ).toEqual([
      ['m-elena', 'tbl-4', 1],
      ['m-mateo', 'tbl-4', 2],
      ['m-lucas', 'tbl-kids', 2],
    ]);
  });

  it('rejects explicit memberId on attendee move and unassign when it does not match the attending roster and leaves seats unchanged', async () => {
    const familyRecord = {
      id: 'g-riv',
      code: 'RIV26',
      guestName: 'Elena Rivera',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      plusOneAllocations: 2,
      members: [
        { id: 'm-elena', invitationCodeId: 'g-riv', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
        { id: 'm-mateo', invitationCodeId: 'g-riv', fullName: 'Mateo Rivera', role: 'adult', displayOrder: 1, tableId: 'tbl-4', seatNumber: 2 },
        { id: 'm-declined', invitationCodeId: 'g-riv', fullName: 'Sofia Rivera', role: 'child', displayOrder: 2, tableId: null, seatNumber: null },
      ],
      subEventRsvps: [
        {
          status: 'attending',
          plusOneCount: 1,
          memberRsvps: [
            { householdMemberId: 'm-elena', status: 'attending' },
            { householdMemberId: 'm-mateo', status: 'attending' },
            { householdMemberId: 'm-declined', status: 'declined' },
          ],
          subEvent: { id: 'se-rec', title: 'Reception', mealOptions: [] },
        },
      ],
    };

    const txMock = {
      invitationCode: {
        findUnique: jest.fn().mockResolvedValue(familyRecord),
        findMany: jest.fn().mockResolvedValue([familyRecord]),
        update: jest.fn(),
      },
      seatingTable: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'tbl-kids',
          name: 'Kids Table',
          shape: 'round',
          capacity: 6,
          isSample: false,
          invitationCodes: [],
          householdMembers: [],
        }),
      },
      householdMember: {
        findMany: jest.fn().mockResolvedValue(familyRecord.members),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      $executeRaw: jest.fn(),
    };

    mockedPrisma.$transaction.mockImplementation(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock)
    );

    const service = new SeatingTableAdminService();

    // Move with stale/foreign memberId (even with companionIndex provided) must reject without falling back
    await expect(
      service.assignSeat('g-riv', 'tbl-kids', 1, 'Admin', {
        scope: 'attendee',
        memberId: 'm-nonexistent',
        companionIndex: 0,
      })
    ).rejects.toThrow('Requested attendee does not belong to the attending household roster.');

    // Move with a member who declined reception must reject
    await expect(
      service.assignSeat('g-riv', 'tbl-kids', 1, 'Admin', {
        scope: 'attendee',
        memberId: 'm-declined',
      })
    ).rejects.toThrow('Requested attendee does not belong to the attending household roster.');

    // Unassign with stale/foreign memberId must reject and must not unassign another member or the household
    await expect(
      service.assignSeat('g-riv', null, null, 'Admin', {
        scope: 'attendee',
        memberId: 'm-nonexistent',
        companionIndex: 0,
      })
    ).rejects.toThrow('Requested attendee does not belong to the attending household roster.');

    // Unassign with declined memberId must also reject
    await expect(
      service.assignSeat('g-riv', null, null, 'Admin', {
        scope: 'attendee',
        memberId: 'm-declined',
      })
    ).rejects.toThrow('Requested attendee does not belong to the attending household roster.');

    expect(txMock.invitationCode.update).not.toHaveBeenCalled();
    expect(txMock.householdMember.update).not.toHaveBeenCalled();
    expect(txMock.householdMember.updateMany).not.toHaveBeenCalled();
    expect(txMock.$executeRaw).not.toHaveBeenCalled();

    // Positional selection still works when memberId is omitted (unassign companionIndex 0 -> Mateo)
    txMock.invitationCode.update.mockResolvedValueOnce({
      ...familyRecord,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [],
    });
    txMock.$executeRaw.mockResolvedValueOnce(1);

    const unassigned = await service.assignSeat('g-riv', null, null, 'Admin', {
      scope: 'attendee',
      companionIndex: 0,
    });
    expect(unassigned.tableId).toBe('tbl-4');
    expect(unassigned.members?.find((m: { id: string }) => m.id === 'm-mateo')?.tableId).toBeNull();
    expect(unassigned.members?.find((m: { id: string }) => m.id === 'm-elena')?.tableId).toBe('tbl-4');
  });

  it('rejects restoreSeatAssignments when a memberAssignment belongs to another household and leaves both unchanged', async () => {
    const familyRecord = {
      id: 'g-riv',
      code: 'RIV26',
      guestName: 'Elena Rivera',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      members: [
        { id: 'm-elena', invitationCodeId: 'g-riv', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
        { id: 'm-mateo', invitationCodeId: 'g-riv', fullName: 'Mateo Rivera', role: 'adult', displayOrder: 1, tableId: 'tbl-4', seatNumber: 2 },
      ],
      subEventRsvps: [],
    };

    const txMock = {
      invitationCode: {
        findMany: jest.fn().mockResolvedValue([familyRecord]),
        update: jest.fn(),
      },
      seatingTable: {
        findMany: jest.fn(),
      },
      householdMember: {
        findMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      $executeRaw: jest.fn(),
    };

    mockedPrisma.$transaction.mockImplementation(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock)
    );

    const service = new SeatingTableAdminService();

    await expect(
      service.restoreSeatAssignments([
        {
          invitationCodeId: 'g-riv',
          tableId: 'tbl-4',
          seatNumber: 1,
          memberAssignments: [
            { memberId: 'm-elena', tableId: 'tbl-4', seatNumber: 1 },
            { memberId: 'm-other-household', tableId: 'tbl-kids', seatNumber: 1 },
          ],
        },
      ])
    ).rejects.toThrow('Member assignment does not belong to the specified invitation.');

    expect(txMock.seatingTable.findMany).not.toHaveBeenCalled();
    expect(txMock.invitationCode.update).not.toHaveBeenCalled();
    expect(txMock.householdMember.update).not.toHaveBeenCalled();
    expect(txMock.householdMember.updateMany).not.toHaveBeenCalled();
    expect(txMock.$executeRaw).not.toHaveBeenCalled();
  });

  it('validates capacity and duplicate seats while displacing colliding relational occupants during per-member restoreSeatAssignments', async () => {
    const familyRecord = {
      id: 'g-riv',
      code: 'RIV26',
      guestName: 'Elena Rivera',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      members: [
        { id: 'm-elena', invitationCodeId: 'g-riv', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
        { id: 'm-lucas', invitationCodeId: 'g-riv', fullName: 'Lucas Rivera', role: 'child', displayOrder: 1, tableId: null, seatNumber: null },
      ],
      subEventRsvps: [],
    };
    const otherKid = {
      id: 'g-other-kid',
      code: 'KID01',
      guestName: 'Mia Chen',
      used: true,
      tableId: 'tbl-kids',
      seatNumber: 2,
      plusOneSeatNumbers: [],
      members: [
        { id: 'm-mia', invitationCodeId: 'g-other-kid', fullName: 'Mia Chen', role: 'child', displayOrder: 0, tableId: 'tbl-kids', seatNumber: 2 },
      ],
      subEventRsvps: [],
    };

    const txMock = {
      invitationCode: {
        findMany: jest.fn().mockResolvedValue([familyRecord]),
        update: jest.fn(),
      },
      seatingTable: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'tbl-4',
            name: 'Table 4',
            shape: 'round',
            capacity: 4,
            isSample: false,
            invitationCodes: [familyRecord],
            householdMembers: [],
          },
          {
            id: 'tbl-kids',
            name: 'Kids Table',
            shape: 'round',
            capacity: 4,
            isSample: false,
            invitationCodes: [otherKid],
            householdMembers: [],
          },
        ]),
      },
      householdMember: {
        findMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      $executeRaw: jest.fn(),
    };

    mockedPrisma.$transaction.mockImplementation(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock)
    );

    const service = new SeatingTableAdminService();

    // Out-of-bounds seat exceeding Kids Table capacity (4) still fails validation
    await expect(
      service.restoreSeatAssignments([
        {
          invitationCodeId: 'g-riv',
          tableId: 'tbl-4',
          seatNumber: 1,
          memberAssignments: [
            { memberId: 'm-elena', tableId: 'tbl-4', seatNumber: 1 },
            { memberId: 'm-lucas', tableId: 'tbl-kids', seatNumber: 5 },
          ],
        },
      ])
    ).rejects.toThrow('Seat 5 exceeds capacity 4 for table "Kids Table".');

    // Duplicate seat within the same restore payload still fails validation
    await expect(
      service.restoreSeatAssignments([
        {
          invitationCodeId: 'g-riv',
          tableId: 'tbl-4',
          seatNumber: 1,
          memberAssignments: [
            { memberId: 'm-elena', tableId: 'tbl-4', seatNumber: 1 },
            { memberId: 'm-lucas', tableId: 'tbl-4', seatNumber: 1 },
          ],
        },
      ])
    ).rejects.toThrow('Seat 1 at table "Table 4" is assigned to multiple attendees.');

    // Headcount capacity check still rejects when table has no spare capacity
    txMock.seatingTable.findMany.mockResolvedValueOnce([
      {
        id: 'tbl-4',
        name: 'Table 4',
        shape: 'round',
        capacity: 4,
        isSample: false,
        invitationCodes: [familyRecord],
        householdMembers: [],
      },
      {
        id: 'tbl-kids',
        name: 'Kids Table',
        shape: 'round',
        capacity: 1,
        isSample: false,
        invitationCodes: [otherKid],
        householdMembers: [],
      },
    ]);
    await expect(
      service.restoreSeatAssignments([
        {
          invitationCodeId: 'g-riv',
          tableId: 'tbl-4',
          seatNumber: 1,
          memberAssignments: [
            { memberId: 'm-elena', tableId: 'tbl-4', seatNumber: 1 },
            { memberId: 'm-lucas', tableId: 'tbl-kids', seatNumber: 1 },
          ],
        },
      ])
    ).rejects.toThrow('Validation Error:');

    expect(txMock.invitationCode.update).not.toHaveBeenCalled();
    expect(txMock.householdMember.update).not.toHaveBeenCalled();
    expect(txMock.householdMember.updateMany).not.toHaveBeenCalled();
    expect(txMock.$executeRaw).not.toHaveBeenCalled();

    // Restoring Lucas onto occupied Kids Table Seat 2 displaces Mia Chen's seatNumber to null
    // while preserving Mia Chen's tableId and persisting + auditing both guests in one transaction
    txMock.$executeRaw.mockResolvedValueOnce(3).mockResolvedValueOnce(2);

    const displacedRestore = await service.restoreSeatAssignments([
      {
        invitationCodeId: 'g-riv',
        tableId: 'tbl-4',
        seatNumber: 1,
        memberAssignments: [
          { memberId: 'm-elena', tableId: 'tbl-4', seatNumber: 1 },
          { memberId: 'm-lucas', tableId: 'tbl-kids', seatNumber: 2 },
        ],
      },
    ]);

    expect(txMock.$executeRaw).toHaveBeenCalledTimes(2);
    expect(txMock.invitationCode.update).not.toHaveBeenCalled();
    expect(createBatchAuditSnapshots).toHaveBeenCalledTimes(1);
    expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
      'InvitationCode',
      [
        {
          entityId: 'g-riv',
          data: {
            tableId: 'tbl-4',
            seatNumber: 1,
            plusOneSeatNumbers: [],
            action: 'undo',
          },
        },
        {
          entityId: 'g-other-kid',
          data: {
            tableId: 'tbl-kids',
            seatNumber: null,
            plusOneSeatNumbers: [],
            action: 'undo',
          },
        },
      ],
      'Admin',
      txMock
    );
    expect(displacedRestore.updatedGuests).toHaveLength(2);
    const restoredRiv = displacedRestore.updatedGuests.find((g: { id: string }) => g.id === 'g-riv');
    const displacedMia = displacedRestore.updatedGuests.find(
      (g: { id: string }) => g.id === 'g-other-kid'
    );
    expect(
      restoredRiv.members.map(
        (m: { id: string; tableId?: string | null; seatNumber: number | null }) => [
          m.id,
          m.tableId,
          m.seatNumber,
        ]
      )
    ).toEqual([
      ['m-elena', 'tbl-4', 1],
      ['m-lucas', 'tbl-kids', 2],
    ]);
    expect(displacedMia.tableId).toBe('tbl-kids');
    expect(displacedMia.seatNumber).toBeNull();
    expect(
      displacedMia.members.map(
        (m: { id: string; tableId?: string | null; seatNumber: number | null }) => [
          m.id,
          m.tableId,
          m.seatNumber,
        ]
      )
    ).toEqual([['m-mia', 'tbl-kids', null]]);

    // Valid split-household restore to unoccupied chair (Kids Table Seat 3) succeeds without displacing Mia
    txMock.$executeRaw.mockClear();
    (createBatchAuditSnapshots as jest.Mock).mockClear();
    txMock.$executeRaw.mockResolvedValueOnce(2).mockResolvedValueOnce(1);

    const restored = await service.restoreSeatAssignments([
      {
        invitationCodeId: 'g-riv',
        tableId: 'tbl-4',
        seatNumber: 1,
        memberAssignments: [
          { memberId: 'm-elena', tableId: 'tbl-4', seatNumber: 1 },
          { memberId: 'm-lucas', tableId: 'tbl-kids', seatNumber: 3 },
        ],
      },
    ]);

    expect(txMock.$executeRaw).toHaveBeenCalledTimes(2);
    expect(txMock.invitationCode.update).not.toHaveBeenCalled();
    expect(createBatchAuditSnapshots).toHaveBeenCalledTimes(1);
    expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
      'InvitationCode',
      [
        {
          entityId: 'g-riv',
          data: {
            tableId: 'tbl-4',
            seatNumber: 1,
            plusOneSeatNumbers: [],
            action: 'undo',
          },
        },
      ],
      'Admin',
      txMock
    );
    expect(restored.updatedGuests).toHaveLength(1);
    expect(
      restored.updatedGuests[0].members.map(
        (m: { id: string; tableId?: string | null; seatNumber: number | null }) => [
          m.id,
          m.tableId,
          m.seatNumber,
        ]
      )
    ).toEqual([
      ['m-elena', 'tbl-4', 1],
      ['m-lucas', 'tbl-kids', 3],
    ]);
  });

  it('clears only members seated at the deleted table in SeatingTableAdminService.delete while preserving split household members at other tables', async () => {
    const splitFamily = {
      id: 'g-riv',
      code: 'RIV26',
      guestName: 'Elena Rivera',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      members: [
        { id: 'm-elena', invitationCodeId: 'g-riv', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
        { id: 'm-mateo', invitationCodeId: 'g-riv', fullName: 'Mateo Rivera', role: 'adult', displayOrder: 1, tableId: 'tbl-4', seatNumber: 2 },
        { id: 'm-lucas', invitationCodeId: 'g-riv', fullName: 'Lucas Rivera', role: 'child', displayOrder: 2, tableId: 'tbl-kids', seatNumber: 1 },
      ],
      subEventRsvps: [],
    };

    const txMock = {
      invitationCode: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([splitFamily]),
        update: jest.fn().mockResolvedValue({ ...splitFamily, tableId: 'tbl-4', seatNumber: 1, plusOneSeatNumbers: [2] }),
      },
      householdMember: {
        findMany: jest.fn().mockResolvedValue([splitFamily.members[2]]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      seatingTable: {
        delete: jest.fn().mockResolvedValue({ id: 'tbl-kids', name: 'Kids Table', capacity: 6 }),
      },
    };

    mockedPrisma.$transaction.mockImplementation(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock)
    );

    const service = new SeatingTableAdminService();
    const deleted = await service.delete('tbl-kids', 'Admin');

    expect(deleted.id).toBe('tbl-kids');
    expect(txMock.householdMember.updateMany).toHaveBeenCalledWith({
      where: { tableId: 'tbl-kids' },
      data: { tableId: null, seatNumber: null },
    });
    expect(txMock.invitationCode.update).toHaveBeenCalledWith({
      where: { id: 'g-riv' },
      data: {
        tableId: 'tbl-4',
        seatNumber: 1,
        plusOneSeatNumbers: [2],
      },
    });
  });

  it('supports intra-household and cross-household cross-table swaps in SeatingTableAdminService.assignSeat', async () => {
    const splitFamily = {
      id: 'g-riv',
      code: 'RIV26',
      guestName: 'Elena Rivera',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      members: [
        { id: 'm-elena', invitationCodeId: 'g-riv', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
        { id: 'm-mateo', invitationCodeId: 'g-riv', fullName: 'Mateo Rivera', role: 'adult', displayOrder: 1, tableId: 'tbl-4', seatNumber: 2 },
        { id: 'm-lucas', invitationCodeId: 'g-riv', fullName: 'Lucas Rivera', role: 'child', displayOrder: 2, tableId: 'tbl-kids', seatNumber: 1 },
      ],
      subEventRsvps: [],
    };
    const otherKid = {
      id: 'g-mia',
      code: 'MIA01',
      guestName: 'Mia Chen',
      used: true,
      tableId: 'tbl-kids',
      seatNumber: 2,
      plusOneSeatNumbers: [],
      members: [
        { id: 'm-mia', invitationCodeId: 'g-mia', fullName: 'Mia Chen', role: 'child', displayOrder: 0, tableId: 'tbl-kids', seatNumber: 2 },
      ],
      subEventRsvps: [],
    };

    const table4 = {
      id: 'tbl-4',
      name: 'Table 4',
      shape: 'round',
      capacity: 4,
      isSample: false,
      invitationCodes: [splitFamily],
      householdMembers: [],
    };
    const kidsTable = {
      id: 'tbl-kids',
      name: 'Kids Table',
      shape: 'round',
      capacity: 4,
      isSample: false,
      invitationCodes: [splitFamily, otherKid],
      householdMembers: [],
    };

    const txMock = {
      invitationCode: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
          where.id === 'g-riv' ? splitFamily : otherKid
        ),
        findMany: jest.fn().mockResolvedValue([splitFamily, otherKid]),
        update: jest.fn().mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
          ...(where.id === 'g-riv' ? splitFamily : otherKid),
          ...data,
        })),
      },
      seatingTable: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
          where.id === 'tbl-4' ? table4 : kidsTable
        ),
      },
      householdMember: {
        findMany: jest.fn().mockResolvedValue(splitFamily.members),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      $executeRaw: jest.fn().mockResolvedValue(2),
    };

    mockedPrisma.$transaction.mockImplementation(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock)
    );

    const service = new SeatingTableAdminService();

    // 1. Intra-household cross-table swap: Lucas (tbl-kids seat 1) <-> Mateo (tbl-4 seat 2)
    const intraSwap = await service.assignSeat('g-riv', 'tbl-4', 2, 'Admin', {
      scope: 'attendee',
      memberId: 'm-lucas',
      swapWithSeatNumber: 2,
    });
    expect(
      intraSwap.members.map((m: { id: string; tableId?: string | null; seatNumber: number | null }) => [
        m.id,
        m.tableId,
        m.seatNumber,
      ])
    ).toEqual([
      ['m-elena', 'tbl-4', 1],
      ['m-mateo', 'tbl-kids', 1],
      ['m-lucas', 'tbl-4', 2],
    ]);

    // 2. Cross-household cross-table swap: Mateo (tbl-4 seat 2) <-> Mia (tbl-kids seat 2)
    const crossSwap = await service.assignSeat('g-riv', 'tbl-kids', 2, 'Admin', {
      scope: 'attendee',
      memberId: 'm-mateo',
      swapWithSeatNumber: 2,
    });
    expect(crossSwap.members.find((m: { id: string }) => m.id === 'm-mateo')).toEqual(
      expect.objectContaining({ tableId: 'tbl-kids', seatNumber: 2 })
    );
    expect(crossSwap.displacedGuests?.[0]).toEqual(
      expect.objectContaining({ id: 'g-mia', tableId: 'tbl-4', seatNumber: 2 })
    );
  });

  it('allows cross-table attendee swap into a full destination table while rejecting non-swap moves, landmark targets, and handling no-op moves', async () => {
    const familyA = {
      id: 'g-fam-a',
      code: 'FAMA',
      guestName: 'Elena Rivera',
      used: true,
      tableId: 'tbl-a',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      members: [
        { id: 'm-elena', invitationCodeId: 'g-fam-a', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-a', seatNumber: 1 },
        { id: 'm-lucas', invitationCodeId: 'g-fam-a', fullName: 'Lucas Rivera', role: 'child', displayOrder: 1, tableId: 'tbl-a', seatNumber: 2 },
      ],
      subEventRsvps: [],
    };
    const guestB1 = {
      id: 'g-b1',
      code: 'GB1',
      guestName: 'Mia Chen',
      used: true,
      tableId: 'tbl-full',
      seatNumber: 1,
      plusOneSeatNumbers: [],
      members: [
        { id: 'm-mia', invitationCodeId: 'g-b1', fullName: 'Mia Chen', role: 'child', displayOrder: 0, tableId: 'tbl-full', seatNumber: 1 },
      ],
      subEventRsvps: [],
    };
    const guestB2 = {
      id: 'g-b2',
      code: 'GB2',
      guestName: 'Leo Park',
      used: true,
      tableId: 'tbl-full',
      seatNumber: 2,
      plusOneSeatNumbers: [],
      members: [
        { id: 'm-leo', invitationCodeId: 'g-b2', fullName: 'Leo Park', role: 'child', displayOrder: 0, tableId: 'tbl-full', seatNumber: 2 },
      ],
      subEventRsvps: [],
    };

    const tableA = {
      id: 'tbl-a',
      name: 'Table A',
      shape: 'round',
      capacity: 4,
      isSample: false,
      invitationCodes: [familyA],
      householdMembers: [],
    };
    const fullTable = {
      id: 'tbl-full',
      name: 'Full Kids Table',
      shape: 'round',
      capacity: 2,
      isSample: false,
      invitationCodes: [guestB1, guestB2],
      householdMembers: [],
    };
    const landmarkTable = {
      id: 'tbl-stage',
      name: 'Dance Floor',
      shape: 'dance_floor',
      capacity: 0,
      isSample: false,
      invitationCodes: [],
      householdMembers: [],
    };

    const txMock = {
      invitationCode: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => {
          if (where.id === 'g-fam-a') return familyA;
          if (where.id === 'g-b1') return guestB1;
          return guestB2;
        }),
        findMany: jest.fn().mockResolvedValue([familyA, guestB1, guestB2]),
        update: jest.fn().mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
          ...(where.id === 'g-fam-a' ? familyA : where.id === 'g-b1' ? guestB1 : guestB2),
          ...data,
        })),
      },
      seatingTable: {
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => {
          if (where.id === 'tbl-a') return tableA;
          if (where.id === 'tbl-full') return fullTable;
          return landmarkTable;
        }),
      },
      householdMember: {
        findMany: jest.fn().mockResolvedValue(familyA.members),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      $executeRaw: jest.fn().mockResolvedValue(2),
    };

    mockedPrisma.$transaction.mockImplementation(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock)
    );

    const service = new SeatingTableAdminService();

    // 1. Reject moving attendee to landmark
    await expect(
      service.assignSeat('g-fam-a', 'tbl-stage', 1, 'Admin', {
        scope: 'attendee',
        memberId: 'm-lucas',
      })
    ).rejects.toThrow(/Cannot assign guests to landmark/i);

    // 2. Reject non-swap move to full table without open seat
    await expect(
      service.assignSeat('g-fam-a', 'tbl-full', null, 'Admin', {
        scope: 'attendee',
        memberId: 'm-lucas',
      })
    ).rejects.toThrow(/has reached its maximum capacity of 2/i);

    // 3. No-op when moving member to their exact current table + seat
    const noopResult = await service.assignSeat('g-fam-a', 'tbl-a', 2, 'Admin', {
      scope: 'attendee',
      memberId: 'm-lucas',
    });
    expect(noopResult).toBe(familyA);
    expect(txMock.invitationCode.update).not.toHaveBeenCalled();

    // 4. Cross-table swap into FULL destination table succeeds and preserves headcounts (2 and 2)
    const swapResult = await service.assignSeat('g-fam-a', 'tbl-full', 2, 'Admin', {
      scope: 'attendee',
      memberId: 'm-lucas',
      swapWithSeatNumber: 2,
    });
    expect(swapResult.members.find((m: { id: string }) => m.id === 'm-lucas')).toEqual(
      expect.objectContaining({ tableId: 'tbl-full', seatNumber: 2 })
    );
    expect(swapResult.displacedGuests?.[0]).toEqual(
      expect.objectContaining({ id: 'g-b2', tableId: 'tbl-a', seatNumber: 2 })
    );

    const nextTableAGuests = [
      swapResult as unknown as InvitationCodeDTO,
      {
        ...guestB2,
        tableId: 'tbl-a',
        seatNumber: 2,
        members: [{ ...guestB2.members[0], tableId: 'tbl-a', seatNumber: 2 }],
      } as unknown as InvitationCodeDTO,
    ];
    const nextFullTableGuests = [
      guestB1 as unknown as InvitationCodeDTO,
      swapResult as unknown as InvitationCodeDTO,
    ];
    expect(getGuestsHeadcount(nextTableAGuests, 'tbl-a')).toBe(2);
    expect(getGuestsHeadcount(nextFullTableGuests, 'tbl-full')).toBe(2);
  });

  it('rejects duplicate memberIds, invalid seat numbers, capacity overflow, and duplicate claimed seats in restoreSeatAssignments', async () => {
    const family = {
      id: 'g-fam',
      code: 'FAM1',
      guestName: 'Elena Rivera',
      used: true,
      tableId: null,
      seatNumber: null,
      plusOneSeatNumbers: [],
      members: [
        { id: 'm-elena', invitationCodeId: 'g-fam', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: null, seatNumber: null },
        { id: 'm-lucas', invitationCodeId: 'g-fam', fullName: 'Lucas Rivera', role: 'child', displayOrder: 1, tableId: null, seatNumber: null },
      ],
      subEventRsvps: [],
    };
    const smallTable = {
      id: 'tbl-small',
      name: 'Small Table',
      shape: 'round',
      capacity: 2,
      isSample: false,
      invitationCodes: [],
      householdMembers: [],
    };

    const txMock = {
      invitationCode: {
        findMany: jest.fn().mockResolvedValue([family]),
        update: jest.fn(),
      },
      seatingTable: {
        findMany: jest.fn().mockResolvedValue([smallTable]),
      },
      householdMember: {
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      $executeRaw: jest.fn(),
    };
    mockedPrisma.$transaction.mockImplementation(async (cb: (tx: typeof txMock) => Promise<unknown>) =>
      cb(txMock)
    );

    const service = new SeatingTableAdminService();

    // Duplicate memberId
    await expect(
      service.restoreSeatAssignments([
        {
          invitationCodeId: 'g-fam',
          tableId: 'tbl-small',
          seatNumber: 1,
          memberAssignments: [
            { memberId: 'm-elena', tableId: 'tbl-small', seatNumber: 1 },
            { memberId: 'm-elena', tableId: 'tbl-small', seatNumber: 2 },
          ],
        },
      ])
    ).rejects.toThrow(/Duplicate member/i);

    // Invalid seatNumber (0)
    await expect(
      service.restoreSeatAssignments([
        {
          invitationCodeId: 'g-fam',
          tableId: 'tbl-small',
          seatNumber: 1,
          memberAssignments: [
            { memberId: 'm-elena', tableId: 'tbl-small', seatNumber: 0 },
          ],
        },
      ])
    ).rejects.toThrow(/positive integer/i);

    // Seat exceeds table capacity
    await expect(
      service.restoreSeatAssignments([
        {
          invitationCodeId: 'g-fam',
          tableId: 'tbl-small',
          seatNumber: 1,
          memberAssignments: [
            { memberId: 'm-elena', tableId: 'tbl-small', seatNumber: 5 },
          ],
        },
      ])
    ).rejects.toThrow(/exceeds capacity 2/i);

    // Duplicate claimed seat across two members at the same table
    await expect(
      service.restoreSeatAssignments([
        {
          invitationCodeId: 'g-fam',
          tableId: 'tbl-small',
          seatNumber: 1,
          memberAssignments: [
            { memberId: 'm-elena', tableId: 'tbl-small', seatNumber: 1 },
            { memberId: 'm-lucas', tableId: 'tbl-small', seatNumber: 1 },
          ],
        },
      ])
    ).rejects.toThrow(/assigned to multiple attendees/i);

    expect(txMock.invitationCode.update).not.toHaveBeenCalled();
    expect(txMock.householdMember.update).not.toHaveBeenCalled();
  });

  describe('Scalar householdMembers projection and lazy split-household hydration', () => {
    const makeRelationalSplitFamily = () => ({
      id: 'inv-split-fam',
      code: 'RIV26',
      guestName: 'Elena Rivera',
      householdName: 'Rivera Family',
      tableId: 'tbl-main',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      plusOneAllocations: 2,
      used: true,
      isSample: false,
      partyTags: [],
      extraFields: { attending: true },
      members: [
        {
          id: 'mem-elena',
          invitationCodeId: 'inv-split-fam',
          fullName: 'Elena Rivera',
          role: 'PRIMARY',
          displayOrder: 0,
          tableId: 'tbl-main',
          seatNumber: 1,
        },
        {
          id: 'mem-mateo',
          invitationCodeId: 'inv-split-fam',
          fullName: 'Mateo Rivera',
          role: 'PARTNER',
          displayOrder: 1,
          tableId: 'tbl-main',
          seatNumber: 2,
        },
        {
          id: 'mem-lucas',
          invitationCodeId: 'inv-split-fam',
          fullName: 'Lucas Rivera',
          role: 'CHILD',
          displayOrder: 2,
          tableId: 'tbl-kids',
          seatNumber: 1,
        },
      ],
      subEventRsvps: [
        {
          id: 'rsvp-riv',
          subEventId: 'ev-rec',
          status: 'attending',
          memberRsvps: [
            { householdMemberId: 'mem-elena', status: 'attending', mealOptionId: 'salmon' },
            { householdMemberId: 'mem-mateo', status: 'attending', mealOptionId: 'steak' },
            { householdMemberId: 'mem-lucas', status: 'attending', mealOptionId: 'pasta' },
          ],
          subEvent: {
            id: 'ev-rec',
            title: 'Reception',
            mealOptions: [
              { id: 'salmon', label: 'Salmon' },
              { id: 'steak', label: 'Steak' },
              { id: 'pasta', label: 'Kids Pasta' },
            ],
          },
        },
      ],
    });

    afterEach(() => {
      delete (mockedPrisma.householdMember as { findMany?: jest.Mock }).findMany;
    });

    it('projects only invitationCodeId in defaultQueryArgs, reuses sibling-table households with zero fallback queries, and strips householdMembers', async () => {
      (mockedPrisma.householdMember as { findMany?: jest.Mock }).findMany = jest.fn();
      const splitFamily = makeRelationalSplitFamily();

      mockedPrisma.seatingTable.findMany.mockResolvedValue([
        {
          id: 'tbl-main',
          name: 'Main Table',
          shape: 'round',
          capacity: 8,
          isSample: false,
          invitationCodes: [splitFamily],
          householdMembers: [
            { invitationCodeId: 'inv-split-fam' },
            { invitationCodeId: 'inv-split-fam' },
          ],
        },
        {
          id: 'tbl-kids',
          name: 'Kids Table',
          shape: 'round',
          capacity: 6,
          isSample: false,
          invitationCodes: [],
          householdMembers: [
            { invitationCodeId: 'inv-split-fam' },
            { invitationCodeId: 'inv-split-fam' },
          ],
        },
      ]);

      const service = new SeatingTableAdminService();
      const tables = await service.findMany({ take: 20, skip: 0, orderBy: { name: 'asc' } });

      // Assert scalar select projection (no nested invitationCode include) and preserved pagination/sorting
      expect(mockedPrisma.seatingTable.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 20,
          skip: 0,
          orderBy: { name: 'asc' },
          include: expect.objectContaining({
            householdMembers: {
              orderBy: { seatNumber: 'asc' },
              select: { invitationCodeId: true },
            },
          }),
        })
      );
      const queryArgs = mockedPrisma.seatingTable.findMany.mock.calls[0][0];
      expect(queryArgs.include.householdMembers).not.toHaveProperty('include');

      // Sibling table already loaded inv-split-fam -> zero fallback invitationCode.findMany calls
      expect(mockedPrisma.invitationCode.findMany).not.toHaveBeenCalled();

      // Secondary table receives hydrated split household without duplicates
      expect(tables).toHaveLength(2);
      expect(tables[0].invitationCodes?.map((g) => g.id)).toEqual(['inv-split-fam']);
      expect(tables[1].invitationCodes?.map((g) => g.id)).toEqual(['inv-split-fam']);
      expect(tables[1].invitationCodes?.[0]?.members).toHaveLength(3);
      expect((tables[1].invitationCodes?.[0] as { subEventRsvps?: unknown[] } | undefined)?.subEventRsvps).toHaveLength(1);

      // householdMembers must never leak into returned or serialized table payloads
      for (const table of tables) {
        expect('householdMembers' in table).toBe(false);
      }
      expect(JSON.stringify(tables)).not.toContain('householdMembers');
    });

    it('lazily batch-fetches only truly missing split households for paginated findMany and single-table findById and strips householdMembers', async () => {
      (mockedPrisma.householdMember as { findMany?: jest.Mock }).findMany = jest.fn();
      const splitFamily = makeRelationalSplitFamily();
      const secondSplitFamily = {
        ...splitFamily,
        id: 'inv-split-2',
        code: 'KIM26',
        guestName: 'Sora Kim',
      };

      // Paginated findMany returning only the secondary table where primary tables were on another page
      mockedPrisma.seatingTable.findMany.mockResolvedValue([
        {
          id: 'tbl-kids',
          name: 'Kids Table',
          shape: 'round',
          capacity: 6,
          isSample: false,
          invitationCodes: [],
          householdMembers: [
            { invitationCodeId: 'inv-split-fam' },
            { invitationCodeId: 'inv-split-2' },
            { invitationCodeId: 'inv-split-fam' },
          ],
        },
      ]);
      mockedPrisma.invitationCode.findMany.mockResolvedValue([splitFamily, secondSplitFamily]);

      const service = new SeatingTableAdminService();
      const pageTables = await service.findMany({ take: 1, skip: 1 });

      expect(mockedPrisma.invitationCode.findMany).toHaveBeenCalledTimes(1);
      expect(mockedPrisma.invitationCode.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['inv-split-fam', 'inv-split-2'] } },
        include: expect.objectContaining({
          members: { orderBy: { displayOrder: 'asc' } },
          subEventRsvps: expect.any(Object),
        }),
      });
      expect(pageTables[0].invitationCodes?.map((g) => g.id)).toEqual([
        'inv-split-fam',
        'inv-split-2',
      ]);
      expect('householdMembers' in pageTables[0]).toBe(false);

      // Single-table findById
      jest.clearAllMocks();
      mockedPrisma.seatingTable.findUnique.mockResolvedValue({
        id: 'tbl-kids',
        name: 'Kids Table',
        shape: 'round',
        capacity: 6,
        isSample: false,
        invitationCodes: [],
        householdMembers: [{ invitationCodeId: 'inv-split-fam' }],
      });
      mockedPrisma.invitationCode.findMany.mockResolvedValue([splitFamily]);

      const singleTable = await service.findById('tbl-kids');
      expect(mockedPrisma.invitationCode.findMany).toHaveBeenCalledTimes(1);
      expect(singleTable?.invitationCodes?.map((g) => g.id)).toEqual(['inv-split-fam']);
      expect(singleTable && 'householdMembers' in singleTable).toBe(false);
    });

    it('uses scalar householdMembers projection and lazy hydration in findTableWithOccupants and restoreSeatAssignments', async () => {
      const splitFamily = makeRelationalSplitFamily();
      const incomingGuest = {
        id: 'inv-incoming',
        code: 'IN01',
        guestName: 'Noah Brooks',
        used: true,
        tableId: null,
        seatNumber: null,
        plusOneSeatNumbers: [],
        plusOneAllocations: 0,
        extraFields: { attending: true },
        members: [
          {
            id: 'mem-noah',
            invitationCodeId: 'inv-incoming',
            fullName: 'Noah Brooks',
            role: 'PRIMARY',
            displayOrder: 0,
            tableId: null,
            seatNumber: null,
          },
        ],
        subEventRsvps: [],
      };

      const txMock = {
        invitationCode: {
          findUnique: jest.fn().mockResolvedValue(incomingGuest),
          findMany: jest.fn().mockImplementation((args: { where?: { id?: { in?: string[] } } }) => {
            const ids = args?.where?.id?.in ?? [];
            const all = [splitFamily, incomingGuest];
            return Promise.resolve(all.filter((g) => ids.includes(g.id)));
          }),
          update: jest.fn(),
        },
        seatingTable: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'tbl-kids',
            name: 'Kids Table',
            shape: 'round',
            capacity: 1,
            isSample: false,
            invitationCodes: [],
            householdMembers: [{ invitationCodeId: 'inv-split-fam' }],
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'tbl-kids',
              name: 'Kids Table',
              shape: 'round',
              capacity: 4,
              isSample: false,
              invitationCodes: [],
              householdMembers: [{ invitationCodeId: 'inv-split-fam' }],
            },
          ]),
        },
        householdMember: {
          findMany: jest.fn().mockResolvedValue(incomingGuest.members),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
      };

      mockedPrisma.$transaction.mockImplementation(
        async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)
      );

      const service = new SeatingTableAdminService();

      // 1. findTableWithOccupants (via assignSeat): capacity 1 is full due to lazily hydrated Lucas at tbl-kids
      await expect(service.assignSeat('inv-incoming', 'tbl-kids', 1)).rejects.toThrow(
        /maximum capacity of 1/i
      );
      const findUniqueArgs = txMock.seatingTable.findUnique.mock.calls[0][0];
      expect(findUniqueArgs.include.householdMembers).toEqual({
        orderBy: { seatNumber: 'asc' },
        select: { invitationCodeId: true },
      });
      expect(findUniqueArgs.include.householdMembers).not.toHaveProperty('include');

      // 2. restoreSeatAssignments: Seat 1 at tbl-kids is occupied by lazily hydrated Lucas,
      //    so restoring Noah to Seat 1 displaces Lucas's seatNumber to null while preserving
      //    Lucas's tableId and leaving Elena/Mateo at tbl-main untouched
      const restoreResult = await service.restoreSeatAssignments([
        {
          invitationCodeId: 'inv-incoming',
          tableId: 'tbl-kids',
          seatNumber: 1,
          memberAssignments: [{ memberId: 'mem-noah', tableId: 'tbl-kids', seatNumber: 1 }],
        },
      ]);

      const displacedSplitFam = restoreResult.updatedGuests.find(
        (g: { id: string }) => g.id === 'inv-split-fam'
      );
      expect(displacedSplitFam).toBeDefined();
      expect(
        displacedSplitFam.members.map(
          (m: { id: string; tableId?: string | null; seatNumber: number | null }) => [
            m.id,
            m.tableId,
            m.seatNumber,
          ]
        )
      ).toEqual([
        ['mem-elena', 'tbl-main', 1],
        ['mem-mateo', 'tbl-main', 2],
        ['mem-lucas', 'tbl-kids', null],
      ]);

      const findManyArgs = txMock.seatingTable.findMany.mock.calls[0][0];
      expect(findManyArgs.include.householdMembers).toEqual({
        orderBy: { seatNumber: 'asc' },
        select: { invitationCodeId: true },
      });
      expect(findManyArgs.include.householdMembers).not.toHaveProperty('include');
    });

    it('handles legacy mocks omitting householdMember.findMany or providing inline householdMembers.invitationCode safely', async () => {
      // Ensure householdMember.findMany is absent (legacy mock client)
      delete (mockedPrisma.householdMember as { findMany?: jest.Mock }).findMany;
      const splitFamily = makeRelationalSplitFamily();

      mockedPrisma.seatingTable.findMany.mockResolvedValue([
        {
          id: 'tbl-kids',
          name: 'Kids Table',
          shape: 'round',
          capacity: 6,
          isSample: false,
          invitationCodes: [],
          householdMembers: [
            {
              id: 'mem-lucas',
              tableId: 'tbl-kids',
              seatNumber: 1,
              invitationCode: splitFamily,
            },
          ],
        },
      ]);

      const service = new SeatingTableAdminService();
      const tables = await service.findMany();

      const queryArgs = mockedPrisma.seatingTable.findMany.mock.calls[0][0];
      expect(queryArgs.include.householdMembers).toBeUndefined();
      expect(mockedPrisma.invitationCode.findMany).not.toHaveBeenCalled();
      expect(tables[0].invitationCodes?.map((g) => g.id)).toEqual(['inv-split-fam']);
      expect('householdMembers' in tables[0]).toBe(false);
    });
  });

  describe('Batched write query-count regressions', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('batches restoreSeatAssignments memberEntries into constant 3 writes for N households without calling syncHouseholdMemberSeatsForBatch', async () => {
      const households = [1, 2, 3, 4].map((idx) => ({
        id: `inv-fam-${idx}`,
        code: `FAM0${idx}`,
        guestName: `Parent ${idx}`,
        used: true,
        tableId: null,
        seatNumber: null,
        plusOneSeatNumbers: [],
        members: [
          {
            id: `mem-p-${idx}`,
            invitationCodeId: `inv-fam-${idx}`,
            fullName: `Parent ${idx}`,
            role: 'primary',
            displayOrder: 0,
            tableId: null,
            seatNumber: null,
          },
          {
            id: `mem-c-${idx}`,
            invitationCodeId: `inv-fam-${idx}`,
            fullName: `Child ${idx}`,
            role: 'child',
            displayOrder: 1,
            tableId: null,
            seatNumber: null,
          },
        ],
        subEventRsvps: [],
      }));

      const txMock = {
        invitationCode: {
          findMany: jest.fn().mockResolvedValue(households),
          update: jest.fn(),
        },
        seatingTable: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'tbl-adults',
              name: 'Adults Table',
              shape: 'round',
              capacity: 8,
              isSample: false,
              invitationCodes: [],
              householdMembers: [],
            },
            {
              id: 'tbl-kids',
              name: 'Kids Table',
              shape: 'round',
              capacity: 8,
              isSample: false,
              invitationCodes: [],
              householdMembers: [],
            },
          ]),
        },
        householdMember: {
          findMany: jest.fn(),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
        $executeRaw: jest.fn().mockResolvedValue(4),
      };

      mockedPrisma.$transaction.mockImplementation(
        async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)
      );

      const service = new SeatingTableAdminService();
      const restored = await service.restoreSeatAssignments(
        households.map((fam, i) => ({
          invitationCodeId: fam.id,
          tableId: 'tbl-adults',
          seatNumber: i + 1,
          memberAssignments: [
            { memberId: fam.members[0].id, tableId: 'tbl-adults', seatNumber: i + 1 },
            { memberId: fam.members[1].id, tableId: 'tbl-kids', seatNumber: i + 1 },
          ],
        })),
        { author: 'Admin' }
      );

      // Constant 3 writes regardless of N=4 households:
      // 1) persistMemberTableSeats ($executeRaw)
      // 2) bulkUpdateInvitationCodeSeats ($executeRaw)
      // 3) createBatchAuditSnapshots
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(2);
      expect(txMock.invitationCode.update).not.toHaveBeenCalled();
      expect(txMock.householdMember.findMany).not.toHaveBeenCalled();
      expect(txMock.householdMember.update).not.toHaveBeenCalled();
      expect(txMock.householdMember.updateMany).not.toHaveBeenCalled();
      expect(createAuditSnapshot).not.toHaveBeenCalled();
      expect(createBatchAuditSnapshots).toHaveBeenCalledTimes(1);
      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'InvitationCode',
        households.map((fam, i) => ({
          entityId: fam.id,
          data: {
            tableId: 'tbl-adults',
            seatNumber: i + 1,
            plusOneSeatNumbers: [],
            action: 'undo',
          },
        })),
        'Admin',
        txMock
      );

      expect(restored.updatedGuests).toHaveLength(4);
      expect(
        restored.updatedGuests.map((g: { id: string; tableId: string | null; seatNumber: number | null; members: Array<{ id: string; tableId?: string | null; seatNumber: number | null }> }) => ({
          id: g.id,
          tableId: g.tableId,
          seatNumber: g.seatNumber,
          memberSeats: g.members.map((m) => [m.id, m.tableId, m.seatNumber]),
        }))
      ).toEqual([
        {
          id: 'inv-fam-1',
          tableId: 'tbl-adults',
          seatNumber: 1,
          memberSeats: [
            ['mem-p-1', 'tbl-adults', 1],
            ['mem-c-1', 'tbl-kids', 1],
          ],
        },
        {
          id: 'inv-fam-2',
          tableId: 'tbl-adults',
          seatNumber: 2,
          memberSeats: [
            ['mem-p-2', 'tbl-adults', 2],
            ['mem-c-2', 'tbl-kids', 2],
          ],
        },
        {
          id: 'inv-fam-3',
          tableId: 'tbl-adults',
          seatNumber: 3,
          memberSeats: [
            ['mem-p-3', 'tbl-adults', 3],
            ['mem-c-3', 'tbl-kids', 3],
          ],
        },
        {
          id: 'inv-fam-4',
          tableId: 'tbl-adults',
          seatNumber: 4,
          memberSeats: [
            ['mem-p-4', 'tbl-adults', 4],
            ['mem-c-4', 'tbl-kids', 4],
          ],
        },
      ]);
    });

    it('narrows relational include and batches affectedGuests into constant 2 writes in SeatingTableAdminService.delete for N households', async () => {
      const affectedGuests = [
        // Household 1: split across tbl-4 (attending) and tbl-kids (deleted) -> stays on tbl-4
        {
          id: 'inv-del-1',
          used: true,
          tableId: 'tbl-4',
          seatNumber: 1,
          plusOneSeatNumbers: [],
          members: [
            { id: 'm-1a', invitationCodeId: 'inv-del-1', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
            { id: 'm-1b', invitationCodeId: 'inv-del-1', displayOrder: 1, tableId: 'tbl-kids', seatNumber: 1 },
          ],
          subEventRsvps: [
            {
              memberRsvps: [
                { householdMemberId: 'm-1a', status: 'attending' },
                { householdMemberId: 'm-1b', status: 'attending' },
              ],
            },
          ],
        },
        // Household 2: remaining member on tbl-4 is DECLINED, attending member was on tbl-kids -> becomes unseated (null)
        {
          id: 'inv-del-2',
          used: true,
          tableId: 'tbl-kids',
          seatNumber: 2,
          plusOneSeatNumbers: [],
          members: [
            { id: 'm-2a', invitationCodeId: 'inv-del-2', displayOrder: 0, tableId: 'tbl-4', seatNumber: 2 },
            { id: 'm-2b', invitationCodeId: 'inv-del-2', displayOrder: 1, tableId: 'tbl-kids', seatNumber: 2 },
          ],
          subEventRsvps: [
            {
              memberRsvps: [
                { householdMemberId: 'm-2a', status: 'declined' },
                { householdMemberId: 'm-2b', status: 'attending' },
              ],
            },
          ],
        },
        // Households 3 & 4: solely on tbl-kids -> become unseated
        {
          id: 'inv-del-3',
          used: true,
          tableId: 'tbl-kids',
          seatNumber: 3,
          plusOneSeatNumbers: [],
          members: [
            { id: 'm-3a', invitationCodeId: 'inv-del-3', displayOrder: 0, tableId: 'tbl-kids', seatNumber: 3 },
          ],
          subEventRsvps: [],
        },
        {
          id: 'inv-del-4',
          used: true,
          tableId: 'tbl-kids',
          seatNumber: 4,
          plusOneSeatNumbers: [],
          members: [
            { id: 'm-4a', invitationCodeId: 'inv-del-4', displayOrder: 0, tableId: 'tbl-kids', seatNumber: 4 },
          ],
          subEventRsvps: [],
        },
      ];

      const txMock = {
        invitationCode: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce(affectedGuests.slice(1))
            .mockResolvedValueOnce(affectedGuests),
          update: jest.fn(),
        },
        householdMember: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'm-1b', invitationCodeId: 'inv-del-1', tableId: 'tbl-kids', seatNumber: 1 },
            { id: 'm-2b', invitationCodeId: 'inv-del-2', tableId: 'tbl-kids', seatNumber: 2 },
            { id: 'm-3a', invitationCodeId: 'inv-del-3', tableId: 'tbl-kids', seatNumber: 3 },
            { id: 'm-4a', invitationCodeId: 'inv-del-4', tableId: 'tbl-kids', seatNumber: 4 },
          ]),
          updateMany: jest.fn().mockResolvedValue({ count: 4 }),
        },
        seatingTable: {
          delete: jest.fn().mockResolvedValue({ id: 'tbl-kids', name: 'Kids Table', capacity: 6 }),
        },
        $executeRaw: jest.fn().mockResolvedValue(4),
      };

      mockedPrisma.$transaction.mockImplementation(
        async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)
      );

      const service = new SeatingTableAdminService();
      const deleted = await service.delete('tbl-kids', 'Admin');

      expect(deleted.id).toBe('tbl-kids');

      // Minimal include drops unused subEvent metadata while preserving memberRsvps attendance filtering
      const affectedQueryArgs = txMock.invitationCode.findMany.mock.calls[1][0];
      expect(affectedQueryArgs.include).toEqual({
        members: { orderBy: { displayOrder: 'asc' } },
        subEventRsvps: {
          select: {
            memberRsvps: {
              select: {
                householdMemberId: true,
                status: true,
              },
            },
          },
        },
      });
      expect(affectedQueryArgs.include.subEventRsvps).not.toHaveProperty('include');

      // Constant 2 writes for N=4 affected households:
      // 1) householdMember.updateMany
      // 2) bulkUpdateInvitationCodeSeats ($executeRaw)
      expect(txMock.householdMember.updateMany).toHaveBeenCalledTimes(1);
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(txMock.invitationCode.update).not.toHaveBeenCalled();

      // Verify declined-member attendance filtering in the bulk SQL parameters:
      // inv-del-1 retains tbl-4 / seat 1; inv-del-2 is cleared to null / null because m-2a declined
      const sqlArg = txMock.$executeRaw.mock.calls[0][0] as { values?: unknown[] };
      expect(sqlArg.values).toEqual([
        'inv-del-1', 'tbl-4', 1,
        'inv-del-2', null, null,
        'inv-del-3', null, null,
        'inv-del-4', null, null,
      ]);
    });
  });
});
