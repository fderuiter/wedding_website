import {
  getSeatingPartyDisplaySummary,
  resolveDetailedSeatAssignments,
  SeatingTableAdminService,
} from '@/features/seating';
import { syncGuestMemberSeatNumbers } from '../utils/seatingHelpers';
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
});
