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
}));

import { prisma } from '@/lib/prisma';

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

  it('validates occupied chairs and capacity before persisting per-member restoreSeatAssignments', async () => {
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

    // Conflict: Kids Table Seat 2 is already occupied by Mia Chen
    await expect(
      service.restoreSeatAssignments([
        {
          invitationCodeId: 'g-riv',
          tableId: 'tbl-4',
          seatNumber: 1,
          memberAssignments: [
            { memberId: 'm-elena', tableId: 'tbl-4', seatNumber: 1 },
            { memberId: 'm-lucas', tableId: 'tbl-kids', seatNumber: 2 },
          ],
        },
      ])
    ).rejects.toThrow('Seat 2 at table "Kids Table" is already occupied.');

    // Out-of-bounds seat exceeding Kids Table capacity (4)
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

    expect(txMock.invitationCode.update).not.toHaveBeenCalled();
    expect(txMock.householdMember.update).not.toHaveBeenCalled();
    expect(txMock.householdMember.updateMany).not.toHaveBeenCalled();
    expect(txMock.$executeRaw).not.toHaveBeenCalled();

    // Valid split-household restore to unoccupied chair (Kids Table Seat 3) succeeds
    txMock.$executeRaw.mockResolvedValueOnce(2);
    txMock.invitationCode.update.mockResolvedValueOnce({
      ...familyRecord,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [],
    });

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

    expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
    expect(txMock.invitationCode.update).toHaveBeenCalledTimes(1);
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
});
