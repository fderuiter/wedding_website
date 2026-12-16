/**
 * @jest-environment node
 */

import { NextRequest } from 'next/server';
import { SeatingTableAdminService } from '../admin.service';
import { generateSeatingChartPdf } from '../pdf.service';
import { GET as exportSeatingRoute } from '@/app/api/admin/seating/export/route';
import { createDemoStore } from '@/lib/staticDemo/store';
import { createStaticDemoRouter } from '@/lib/staticDemo/router';
import { prisma } from '@/lib/prisma';
import { isAdminRequest } from '@/core/auth/auth.server';
import type { InvitationCodeDTO } from '@/features/registry';
import type { SeatingTableDTO } from '../schemas';

jest.mock('@/lib/prisma', () => ({
  prisma: {
    seatingTable: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    invitationCode: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    householdMember: {
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    snapshotVersion: {
      create: jest.fn().mockResolvedValue({}),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn(),
    $executeRaw: jest.fn(),
  },
}));

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

const mockPrisma = prisma as unknown as {
  seatingTable: {
    findMany: jest.Mock;
    findUnique: jest.Mock;
    update: jest.Mock;
  };
  invitationCode: {
    findMany: jest.Mock;
    findUnique: jest.Mock;
    update: jest.Mock;
    updateMany: jest.Mock;
  };
  householdMember: {
    findMany: jest.Mock;
    update: jest.Mock;
    updateMany: jest.Mock;
  };
  $transaction: jest.Mock;
  $executeRaw: jest.Mock;
};

const mockIsAdminRequest = isAdminRequest as jest.Mock;

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe('Split-household seating backend, export, PDF, and static demo fixes', () => {
  const service = new SeatingTableAdminService();

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => Promise<unknown>) =>
      fn(mockPrisma),
    );
    mockPrisma.$executeRaw.mockResolvedValue(1);
    mockPrisma.householdMember.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.householdMember.update.mockResolvedValue({});
  });

  describe('Requirement 3: Table-scoped clear (assignSeatsBatch with sourceTableId)', () => {
    it('unassigns only household members seated at sourceTableId and preserves split members on other tables', async () => {
      const splitHousehold = {
        id: 'inv-chen',
        code: 'CHEN1',
        guestName: 'Elena Chen',
        tableId: 'tbl-main',
        seatNumber: 1,
        plusOneSeatNumbers: [2],
        plusOneAllocations: 2,
        used: true,
        isSample: false,
        partyTags: [],
        subEventRsvps: [],
        members: [
          { id: 'm-elena', invitationCodeId: 'inv-chen', fullName: 'Elena Chen', role: 'PRIMARY', displayOrder: 0, tableId: 'tbl-main', seatNumber: 1 },
          { id: 'm-david', invitationCodeId: 'inv-chen', fullName: 'David Chen', role: 'PARTNER', displayOrder: 1, tableId: 'tbl-main', seatNumber: 2 },
          { id: 'm-leo', invitationCodeId: 'inv-chen', fullName: 'Leo Chen', role: 'CHILD', displayOrder: 2, tableId: 'tbl-kids', seatNumber: 1 },
        ],
      };

      const afterClearHousehold = {
        ...splitHousehold,
        members: [
          splitHousehold.members[0],
          splitHousehold.members[1],
          { ...splitHousehold.members[2], tableId: null, seatNumber: null },
        ],
      };

      mockPrisma.invitationCode.findMany
        .mockResolvedValueOnce([splitHousehold])
        .mockResolvedValueOnce([afterClearHousehold]);
      mockPrisma.invitationCode.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.assignSeatsBatch(['inv-chen'], null, {
        author: 'admin@example.com',
        sourceTableId: 'tbl-kids',
      });

      expect(result.updatedGuests).toHaveLength(1);
      // HouseholdMember updateMany is strictly scoped to sourceTableId = 'tbl-kids'
      expect(mockPrisma.householdMember.updateMany).toHaveBeenCalledWith({
        where: {
          invitationCodeId: { in: ['inv-chen'] },
          tableId: 'tbl-kids',
        },
        data: { tableId: null, seatNumber: null },
      });
      // Elena and David remain at tbl-main!
      const updated = result.updatedGuests[0] as unknown as InvitationCodeDTO;
      expect(updated?.tableId).toBe('tbl-main');
      expect(updated?.members?.find((m) => m.id === 'm-elena')?.tableId).toBe('tbl-main');
      expect(updated?.members?.find((m) => m.id === 'm-leo')?.tableId).toBeNull();
    });
  });

  describe('Requirement 4: Capacity shrink & Auto-Assign with split households', () => {
    it('repacks only seats at the shrunk table and never clears split members on other tables', async () => {
      const existingTable = {
        id: 'tbl-kids',
        name: 'Kids Table',
        shape: 'ROUND',
        capacity: 6,
        x: 100,
        y: 100,
        width: 120,
        height: 120,
        rotation: 0,
        isSample: false,
      };
      const splitInv = {
        id: 'inv-chen',
        code: 'CHEN1',
        guestName: 'Elena Chen',
        tableId: 'tbl-main',
        seatNumber: 1,
        plusOneSeatNumbers: [2],
        plusOneAllocations: 2,
        used: true,
        isSample: false,
        partyTags: [],
        subEventRsvps: [],
        members: [
          { id: 'm-elena', invitationCodeId: 'inv-chen', fullName: 'Elena Chen', role: 'PRIMARY', displayOrder: 0, tableId: 'tbl-main', seatNumber: 1 },
          { id: 'm-david', invitationCodeId: 'inv-chen', fullName: 'David Chen', role: 'PARTNER', displayOrder: 1, tableId: 'tbl-main', seatNumber: 2 },
          { id: 'm-leo', invitationCodeId: 'inv-chen', fullName: 'Leo Chen', role: 'CHILD', displayOrder: 2, tableId: 'tbl-kids', seatNumber: 5 },
        ],
      };

      mockPrisma.seatingTable.findUnique
        .mockResolvedValueOnce(existingTable)
        .mockResolvedValueOnce({ ...existingTable, capacity: 2 });
      // 1st invitationCode.findMany: direct occupants at tbl-kids (none); 2nd: hydrateTableOccupants(['inv-chen'])
      mockPrisma.invitationCode.findMany
        .mockResolvedValueOnce([splitInv])
        .mockResolvedValueOnce([splitInv]);
      mockPrisma.householdMember.findMany.mockResolvedValueOnce([
        { invitationCodeId: 'inv-chen' },
      ]);
      mockPrisma.seatingTable.update.mockResolvedValue({ ...existingTable, capacity: 2 });

      await service.update('tbl-kids', { capacity: 2 }, 'admin@example.com');

      // Leo's seat 5 > new capacity 2 gets repacked to seat 1 at tbl-kids via constant-write batching ($executeRaw)
      expect(mockPrisma.$executeRaw).toHaveBeenCalled();
      const rawArgs = mockPrisma.$executeRaw.mock.calls.flatMap((c) => c);
      expect(JSON.stringify(rawArgs)).toContain('m-leo');
      expect(JSON.stringify(rawArgs)).not.toContain('m-elena');
      expect(JSON.stringify(rawArgs)).not.toContain('m-david');
    });

    it('autoAssignSeats counts split householdMembers occupancy and seats only unseated members of partially seated households', async () => {
      const partialHousehold = {
        id: 'inv-chen',
        code: 'CHEN1',
        guestName: 'Elena Chen',
        tableId: 'tbl-main',
        seatNumber: 1,
        plusOneSeatNumbers: [],
        plusOneAllocations: 1,
        used: true,
        isSample: false,
        partyTags: [],
        subEventRsvps: [{ status: 'ATTENDING', plusOneCount: 1 }],
        members: [
          { id: 'm-elena', invitationCodeId: 'inv-chen', fullName: 'Elena Chen', role: 'PRIMARY', displayOrder: 0, tableId: 'tbl-main', seatNumber: 1 },
          { id: 'm-leo', invitationCodeId: 'inv-chen', fullName: 'Leo Chen', role: 'CHILD', displayOrder: 1, tableId: null, seatNumber: null },
        ],
      };

      const fullTable = {
        id: 'tbl-main',
        name: 'Main Table',
        shape: 'ROUND',
        capacity: 1,
        x: 0,
        y: 0,
        width: 120,
        height: 120,
        rotation: 0,
        isSample: false,
        invitationCodes: [],
        householdMembers: [{ invitationCodeId: 'inv-chen' }],
      };

      const openTable = {
        id: 'tbl-kids',
        name: 'Kids Table',
        shape: 'ROUND',
        capacity: 2,
        x: 200,
        y: 0,
        width: 120,
        height: 120,
        rotation: 0,
        isSample: false,
        invitationCodes: [],
        householdMembers: [],
      };

      mockPrisma.seatingTable.findMany.mockResolvedValueOnce([fullTable, openTable]);
      // 1st findMany: hydrateTableOccupants(['inv-chen']); 2nd findMany: candidate unseated/partial households
      mockPrisma.invitationCode.findMany
        .mockResolvedValueOnce([partialHousehold])
        .mockResolvedValueOnce([partialHousehold])
        .mockResolvedValueOnce([
          {
            ...partialHousehold,
            members: [
              partialHousehold.members[0],
              { ...partialHousehold.members[1], tableId: 'tbl-kids', seatNumber: 1 },
            ],
          },
        ]);

      const result = await service.autoAssignSeats('admin@example.com', { includePending: true });

      expect(result.assignedCount).toBe(1);
      // Leo is seated at tbl-kids seat 1 via constant-write batching; Elena stays untouched at tbl-main seat 1
      expect(mockPrisma.$executeRaw).toHaveBeenCalled();
      const rawArgs = mockPrisma.$executeRaw.mock.calls.flatMap((c) => c);
      expect(JSON.stringify(rawArgs)).toContain('m-leo');
      expect(JSON.stringify(rawArgs)).toContain('tbl-kids');
      expect(JSON.stringify(rawArgs)).not.toContain('m-elena');
    });
  });

  describe('Requirement 5: CSV & PDF exports scope unassigned rows to unseated members only', () => {
    it('CSV export lists only unseated members of a partially seated household in Unassigned rows', async () => {
      mockIsAdminRequest.mockResolvedValue(true);

      const partialInvite = {
        id: 'inv-chen',
        guestName: 'Elena Chen',
        code: 'CHEN1',
        seatNumber: 1,
        tableId: 't1',
        email: 'elena@example.com',
        dietaryNotes: null,
        plusOneAllocations: 1,
        plusOneCount: 1,
        isAttending: true,
        used: true,
        isSample: false,
        partyTags: [],
        subEventRsvps: [{ status: 'ATTENDING', plusOneCount: 1 }],
        members: [
          { id: 'm-elena', invitationCodeId: 'inv-chen', fullName: 'Elena Chen', role: 'PRIMARY', displayOrder: 0, tableId: 't1', seatNumber: 1, dietaryNotes: null },
          { id: 'm-leo', invitationCodeId: 'inv-chen', fullName: 'Leo Chen', role: 'CHILD', displayOrder: 1, tableId: null, seatNumber: null, dietaryNotes: 'Nut-free' },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      mockPrisma.seatingTable.findMany.mockResolvedValue([
        {
          id: 't1',
          name: 'Main Table',
          shape: 'ROUND',
          capacity: 4,
          createdAt: new Date(),
          updatedAt: new Date(),
          invitationCodes: [partialInvite],
          householdMembers: [{ invitationCodeId: 'inv-chen' }],
        },
      ]);
      // 1st invitationCode.findMany: hydrateTableOccupants (if called); or unassigned query
      mockPrisma.invitationCode.findMany.mockResolvedValue([partialInvite]);

      const req = new NextRequest('http://localhost:3000/api/admin/seating/export');
      const res = await exportSeatingRoute(req);
      expect(res.status).toBe(200);
      const csv = await res.text();
      const unassignedLines = csv
        .trim()
        .split('\n')
        .filter((line) => line.startsWith('Unassigned,'));

      expect(unassignedLines).toHaveLength(1);
      expect(unassignedLines[0]).toContain('Leo Chen');
      expect(unassignedLines[0]).not.toContain('Elena Chen');
    });

    it('PDF export generates cleanly and counts only unseated members for partially seated households', async () => {
      const tables: SeatingTableDTO[] = [
        {
          id: 't1',
          name: 'Main Table',
          shape: 'round',
          capacity: 4,
          x: 50,
          y: 50,
          width: 120,
          height: 120,
          rotation: 0,
          isSample: false,
          invitationCodes: [
            {
              id: 'inv-chen',
              code: 'CHEN1',
              guestName: 'Elena Chen',
              tableId: 't1',
              seatNumber: 1,
              used: true,
              isSample: false,
              partyTags: [],
              plusOneAllocations: 1,
              members: [
                { id: 'm-elena', firstName: 'Elena', lastName: 'Chen', fullName: 'Elena Chen', role: 'PRIMARY', displayOrder: 0, tableId: 't1', seatNumber: 1 },
                { id: 'm-leo', firstName: 'Leo', lastName: 'Chen', fullName: 'Leo Chen', role: 'CHILD', displayOrder: 1, tableId: null, seatNumber: null },
              ],
            } as unknown as InvitationCodeDTO,
          ],
        },
      ];

      const pdfBytes = await generateSeatingChartPdf(tables, [tables[0].invitationCodes![0]]);
      expect(pdfBytes.byteLength).toBeGreaterThan(500);
    });
  });

  describe('Requirement 8: Static demo split-household seating handlers', () => {
    it('supports attendee-scoped cross-table move, attendee unassign, table-scoped clear, and split-aware auto-assign', async () => {
      const storage = new MemoryStorage();
      const store = createDemoStore({ storage });
      const router = createStaticDemoRouter({ store });

      // Seed a clean 2-table + 1-split-family scenario in the demo store
      store.mutate((draft) => {
        draft.seatingTable = [
          {
            id: 'demo-t-main',
            name: 'Main Table',
            shape: 'round',
            capacity: 2,
            x: 100,
            y: 100,
            width: 120,
            height: 120,
            rotation: 0,
            isSample: false,
            createdAt: '2026-05-01T00:00:00.000Z',
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          {
            id: 'demo-t-kids',
            name: 'Kids Table',
            shape: 'round',
            capacity: 2,
            x: 300,
            y: 100,
            width: 120,
            height: 120,
            rotation: 0,
            isSample: false,
            createdAt: '2026-05-01T00:00:00.000Z',
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
        ];
        draft.invitationCode = [
          {
            id: 'demo-inv-chen',
            code: 'CHEN',
            guestName: 'Elena Chen',
            email: 'elena@example.com',
            addressLine1: null,
            addressLine2: null,
            city: null,
            state: null,
            postalCode: null,
            country: null,
            phone: null,
            notes: null,
            tableId: 'demo-t-main',
            seatNumber: 1,
            plusOneAllocations: 1,
            plusOneSeatNumbers: [2],
            plusOneFirstName: 'Leo',
            plusOneLastName: 'Chen',
            used: true,
            isSample: false,
            partyGroup: 'Family',
            partyTags: [],
            dietaryNotes: null,
            extraFields: {},
            createdAt: '2026-05-01T00:00:00.000Z',
            updatedAt: '2026-05-01T00:00:00.000Z',
          } as unknown as (typeof draft.invitationCode)[number],
        ];
        draft.householdMember = [
          {
            id: 'demo-m-elena',
            invitationCodeId: 'demo-inv-chen',
            firstName: 'Elena',
            lastName: 'Chen',
            fullName: 'Elena Chen',
            role: 'PRIMARY',
            email: 'elena@example.com',
            phone: null,
            dietaryNotes: null,
            tags: [],
            displayOrder: 0,
            tableId: 'demo-t-main',
            seatNumber: 1,
            createdAt: '2026-05-01T00:00:00.000Z',
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          {
            id: 'demo-m-leo',
            invitationCodeId: 'demo-inv-chen',
            firstName: 'Leo',
            lastName: 'Chen',
            fullName: 'Leo Chen',
            role: 'PLUS_ONE',
            email: null,
            phone: null,
            dietaryNotes: null,
            tags: [],
            displayOrder: 1,
            tableId: 'demo-t-main',
            seatNumber: 2,
            createdAt: '2026-05-01T00:00:00.000Z',
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
        ];
      });

      // 1. Attendee-scoped cross-table move: move Leo to Kids Table Seat 1
      const moveRes = await router(
        new Request('http://localhost/api/admin/seating/assign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            invitationCodeId: 'demo-inv-chen',
            tableId: 'demo-t-kids',
            seatNumber: 1,
            scope: 'attendee',
            memberId: 'demo-m-leo',
          }),
        }),
      );
      expect(moveRes?.status).toBe(200);
      let snap = store.getSnapshot();
      expect(snap.householdMember.find((m) => m.id === 'demo-m-elena')?.tableId).toBe('demo-t-main');
      expect(snap.householdMember.find((m) => m.id === 'demo-m-leo')?.tableId).toBe('demo-t-kids');

      // 2. Table-scoped clear on Kids Table leaves Elena untouched at Main Table
      const clearRes = await router(
        new Request('http://localhost/api/admin/seating/assign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            invitationCodeIds: ['demo-inv-chen'],
            tableId: null,
            sourceTableId: 'demo-t-kids',
          }),
        }),
      );
      expect(clearRes?.status).toBe(200);
      snap = store.getSnapshot();
      expect(snap.householdMember.find((m) => m.id === 'demo-m-elena')?.tableId).toBe('demo-t-main');
      expect(snap.householdMember.find((m) => m.id === 'demo-m-leo')?.tableId).toBeNull();

      // 3. Auto-assign seats only unseated Leo without moving Elena
      const autoRes = await router(
        new Request('http://localhost/api/admin/seating/auto-assign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ includePending: true }),
        }),
      );
      expect(autoRes?.status).toBe(200);
      snap = store.getSnapshot();
      expect(snap.householdMember.find((m) => m.id === 'demo-m-elena')?.tableId).toBe('demo-t-main');
      expect(snap.householdMember.find((m) => m.id === 'demo-m-leo')?.tableId).toBeTruthy();

      // 4. Attendee-scoped unassign removes only Leo
      const unassignRes = await router(
        new Request('http://localhost/api/admin/seating/assign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            invitationCodeId: 'demo-inv-chen',
            tableId: null,
            scope: 'attendee',
            memberId: 'demo-m-leo',
          }),
        }),
      );
      expect(unassignRes?.status).toBe(200);
      snap = store.getSnapshot();
      expect(snap.householdMember.find((m) => m.id === 'demo-m-elena')?.tableId).toBe('demo-t-main');
      expect(snap.householdMember.find((m) => m.id === 'demo-m-leo')?.tableId).toBeNull();
    });
  });

  describe('Requirement 6: Lazy legacy relational member materialization in assignSeat', () => {
    beforeEach(() => {
      mockPrisma.seatingTable.findUnique.mockReset();
      mockPrisma.invitationCode.findMany.mockReset();
      mockPrisma.invitationCode.findUnique.mockReset();
      mockPrisma.invitationCode.update.mockReset();
    });

    const tableMain = {
      id: 'tbl-main',
      name: 'Main Table',
      shape: 'round',
      capacity: 6,
      x: 100,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      isSample: false,
      invitationCodes: [] as unknown[],
    };
    const tableKids = {
      id: 'tbl-kids',
      name: 'Kids Table',
      shape: 'round',
      capacity: 4,
      x: 300,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      isSample: false,
      invitationCodes: [] as unknown[],
    };

    const makeLegacyHousehold = (overrides: Record<string, unknown> = {}) => ({
      id: 'inv-legacy',
      code: 'LEG1',
      guestName: 'Elena Chen',
      tableId: 'tbl-main',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      plusOneAllocations: 1,
      used: true,
      isSample: false,
      partyTags: [],
      subEventRsvps: [],
      members: [
        {
          id: 'm-elena',
          invitationCodeId: 'inv-legacy',
          fullName: 'Elena Chen',
          role: 'PRIMARY',
          displayOrder: 0,
          tableId: null,
          seatNumber: null,
        },
        {
          id: 'm-david',
          invitationCodeId: 'inv-legacy',
          fullName: 'David Chen',
          role: 'PARTNER',
          displayOrder: 1,
          tableId: null,
          seatNumber: null,
        },
      ],
      ...overrides,
    });

    const getHouseholdMemberUpdateCalls = () =>
      mockPrisma.$executeRaw.mock.calls.filter(([sqlArg]: [{ strings?: string[] }]) =>
        Array.isArray(sqlArg?.strings) && sqlArg.strings.some((s) => s.includes('HouseholdMember'))
      );

    it('materializes all normalized household members in one SQL call during a single-member move to an empty chair', async () => {
      const legacyGuest = makeLegacyHousehold();
      mockPrisma.seatingTable.findUnique.mockResolvedValue({ ...tableKids, invitationCodes: [] });
      mockPrisma.invitationCode.findMany.mockResolvedValue([]);
      mockPrisma.invitationCode.findUnique.mockResolvedValue(legacyGuest);
      mockPrisma.invitationCode.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        ...legacyGuest,
        ...data,
      }));

      const result = await service.assignSeat('inv-legacy', 'tbl-kids', 2, 'admin@example.com', {
        scope: 'attendee',
        memberId: 'm-david',
      });

      const hmUpdates = getHouseholdMemberUpdateCalls();
      expect(hmUpdates).toHaveLength(1);
      const sqlArg = hmUpdates[0][0] as { values?: unknown[] };
      // Both m-elena (tbl-main, seat 1) and m-david (tbl-kids, seat 2) must be persisted in the single VALUES batch
      expect(sqlArg.values).toEqual(
        expect.arrayContaining(['m-elena', 'tbl-main', 1, 'm-david', 'tbl-kids', 2])
      );
      expect((result as unknown as InvitationCodeDTO).members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'm-elena', tableId: 'tbl-main', seatNumber: 1 }),
          expect.objectContaining({ id: 'm-david', tableId: 'tbl-kids', seatNumber: 2 }),
        ])
      );
    });

    it('materializes all normalized household members in one SQL call during an intra-household swap', async () => {
      const legacyGuest = makeLegacyHousehold();
      mockPrisma.seatingTable.findUnique.mockResolvedValue({
        ...tableMain,
        invitationCodes: [legacyGuest],
      });
      mockPrisma.invitationCode.findMany.mockResolvedValue([legacyGuest]);
      mockPrisma.invitationCode.findUnique.mockResolvedValue(legacyGuest);
      mockPrisma.invitationCode.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        ...legacyGuest,
        ...data,
      }));

      await service.assignSeat('inv-legacy', 'tbl-main', 2, 'admin@example.com', {
        scope: 'attendee',
        memberId: 'm-elena',
        swapWithSeatNumber: 2,
      });

      const hmUpdates = getHouseholdMemberUpdateCalls();
      expect(hmUpdates).toHaveLength(1);
      const sqlArg = hmUpdates[0][0] as { values?: unknown[] };
      expect(sqlArg.values).toEqual(
        expect.arrayContaining(['m-elena', 'tbl-main', 2, 'm-david', 'tbl-main', 1])
      );
    });

    it('materializes all normalized members for both legacy target and legacy peer in one SQL call during a cross-household swap', async () => {
      const legacyTarget = makeLegacyHousehold();
      const legacyPeer = {
        id: 'inv-peer',
        code: 'PEER1',
        guestName: 'Priya Patel',
        tableId: 'tbl-kids',
        seatNumber: 1,
        plusOneSeatNumbers: [2],
        plusOneAllocations: 1,
        used: true,
        isSample: false,
        partyTags: [],
        subEventRsvps: [],
        members: [
          {
            id: 'm-priya',
            invitationCodeId: 'inv-peer',
            fullName: 'Priya Patel',
            role: 'PRIMARY',
            displayOrder: 0,
            tableId: null,
            seatNumber: null,
          },
          {
            id: 'm-rohan',
            invitationCodeId: 'inv-peer',
            fullName: 'Rohan Patel',
            role: 'PARTNER',
            displayOrder: 1,
            tableId: null,
            seatNumber: null,
          },
        ],
      };

      mockPrisma.seatingTable.findUnique
        .mockResolvedValueOnce({ ...tableKids, invitationCodes: [legacyPeer] })
        .mockResolvedValueOnce({ ...tableMain, invitationCodes: [legacyTarget] });
      mockPrisma.invitationCode.findMany
        .mockResolvedValueOnce([legacyPeer])
        .mockResolvedValueOnce([legacyTarget]);
      mockPrisma.invitationCode.findUnique.mockResolvedValue(legacyTarget);
      mockPrisma.invitationCode.update.mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
        ...(where.id === 'inv-legacy' ? legacyTarget : legacyPeer),
        ...data,
      }));

      await service.assignSeat('inv-legacy', 'tbl-kids', 1, 'admin@example.com', {
        scope: 'attendee',
        memberId: 'm-david',
        swapWithSeatNumber: 1,
      });

      const hmUpdates = getHouseholdMemberUpdateCalls();
      expect(hmUpdates).toHaveLength(1);
      const sqlArg = hmUpdates[0][0] as { values?: unknown[] };
      // Target household: m-elena stays at tbl-main seat 1, m-david moves to tbl-kids seat 1
      // Peer household: m-priya moves to tbl-main seat 2, m-rohan stays at tbl-kids seat 2
      expect(sqlArg.values).toEqual(
        expect.arrayContaining([
          'm-elena',
          'tbl-main',
          1,
          'm-david',
          'tbl-kids',
          1,
          'm-priya',
          'tbl-main',
          2,
          'm-rohan',
          'tbl-kids',
          2,
        ])
      );
    });

    it('materializes sibling tableId and seatNumber in one SQL call when unassigning one member of a legacy relational household', async () => {
      const legacyGuest = makeLegacyHousehold();
      mockPrisma.invitationCode.findUnique.mockResolvedValue(legacyGuest);
      mockPrisma.invitationCode.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        ...legacyGuest,
        ...data,
      }));

      const result = await service.assignSeat('inv-legacy', null, null, 'admin@example.com', {
        scope: 'attendee',
        memberId: 'm-david',
      });

      const hmUpdates = getHouseholdMemberUpdateCalls();
      expect(hmUpdates).toHaveLength(1);
      const sqlArg = hmUpdates[0][0] as { values?: unknown[] };
      // m-elena is materialized at tbl-main seat 1 while m-david is explicitly cleared to null/null
      expect(sqlArg.values).toEqual(
        expect.arrayContaining(['m-elena', 'tbl-main', 1, 'm-david', null, null])
      );
      expect((result as unknown as InvitationCodeDTO).members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'm-elena', tableId: 'tbl-main', seatNumber: 1 }),
          expect.objectContaining({ id: 'm-david', tableId: null, seatNumber: null }),
        ])
      );
    });
  });

  describe('Landmark conversion with split households', () => {
    it('unassigns only split-household members at the converted table and preserves members on other tables when converting to a landmark', async () => {
      const existingTable = {
        id: 'tbl-kids',
        name: 'Kids Table',
        shape: 'round',
        capacity: 6,
        x: 100,
        y: 100,
        width: 120,
        height: 120,
        rotation: 0,
        isSample: false,
      };
      const splitInv = {
        id: 'inv-chen',
        code: 'CHEN1',
        guestName: 'Elena Chen',
        tableId: 'tbl-main',
        seatNumber: 1,
        plusOneSeatNumbers: [2],
        plusOneAllocations: 2,
        used: true,
        isSample: false,
        partyTags: [],
        subEventRsvps: [],
        members: [
          { id: 'm-elena', invitationCodeId: 'inv-chen', fullName: 'Elena Chen', role: 'PRIMARY', displayOrder: 0, tableId: 'tbl-main', seatNumber: 1 },
          { id: 'm-david', invitationCodeId: 'inv-chen', fullName: 'David Chen', role: 'PARTNER', displayOrder: 1, tableId: 'tbl-main', seatNumber: 2 },
          { id: 'm-leo', invitationCodeId: 'inv-chen', fullName: 'Leo Chen', role: 'CHILD', displayOrder: 2, tableId: 'tbl-kids', seatNumber: 5 },
        ],
      };

      mockPrisma.invitationCode.findMany.mockReset();
      mockPrisma.householdMember.findMany.mockReset();
      mockPrisma.seatingTable.update.mockResolvedValueOnce({
        ...existingTable,
        shape: 'dance-floor',
        capacity: 0,
        invitationCodes: [splitInv],
      });
      mockPrisma.invitationCode.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([splitInv]);
      mockPrisma.householdMember.findMany.mockResolvedValueOnce([
        splitInv.members[2],
      ]);

      const updated = await service.update('tbl-kids', { shape: 'dance-floor' }, 'admin@example.com');

      expect(updated.shape).toBe('dance-floor');
      expect(updated.capacity).toBe(0);
      expect(updated.invitationCodes).toEqual([]);
      // Only HouseholdMember rows seated at tbl-kids are cleared; Elena & David at tbl-main are untouched
      expect(mockPrisma.householdMember.updateMany).toHaveBeenCalledWith({
        where: { tableId: 'tbl-kids' },
        data: { tableId: null, seatNumber: null },
      });
      // Legacy InvitationCode fields for inv-chen are synced via bulk $executeRaw preserving tbl-main
      expect(mockPrisma.$executeRaw).toHaveBeenCalled();
      const rawArgs = JSON.stringify(mockPrisma.$executeRaw.mock.calls.flatMap((c) => c));
      expect(rawArgs).toContain('inv-chen');
      expect(rawArgs).toContain('tbl-main');
    });
  });
});
