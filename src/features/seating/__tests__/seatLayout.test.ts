import {
  computeScaledTableDimensions,
  computeSeatPosition,
  computeTableMinBounds,
  repackTableSeatNumbers,
  resolveDetailedSeatAssignments,
  resolveSeatAssignments,
} from '../seatLayout';
import {
  getGuestCompanionNames,
  getGuestPartySize,
  getGuestsHeadcount,
} from '../utils/seatingHelpers';
import { createMockInvitationCode } from '@/testing/factories/registryFactory';

describe('seatLayout shared seating geometry and seat resolution', () => {
  describe('resolveSeatAssignments', () => {
    it('returns an empty map when guests list is empty or undefined or capacity <= 0 (landmark)', () => {
      expect(resolveSeatAssignments(undefined, 8).size).toBe(0);
      expect(resolveSeatAssignments([], 8).size).toBe(0);
      const guest = createMockInvitationCode({ id: 'g-1', guestName: 'Guest 1', seatNumber: 1 });
      expect(resolveSeatAssignments([guest], 0).size).toBe(0);
      expect(resolveDetailedSeatAssignments([guest], 0).size).toBe(0);
    });

    it('claims 3 distinct chairs with attendee names for an invitation with 2 attending plus-ones', () => {
      const partyOfThree = createMockInvitationCode({
        id: 'g-party',
        guestName: 'Alex Rivera',
        seatNumber: 2,
        plusOneSeatNumbers: [3, 4],
        used: true,
        extraFields: {
          attending: true,
          plusOneNames: ['Jordan Rivera', 'Casey Rivera'],
        },
      });
      const soloGuest = createMockInvitationCode({
        id: 'g-solo',
        guestName: 'Sam Patel',
        seatNumber: null,
      });

      const detailed = resolveDetailedSeatAssignments([partyOfThree, soloGuest], 6);
      expect(detailed.size).toBe(4);
      expect(detailed.get(1)?.attendeeName).toBe('Sam Patel');
      expect(detailed.get(1)?.isPlusOne).toBe(false);
      expect(detailed.get(2)?.attendeeName).toBe('Alex Rivera');
      expect(detailed.get(2)?.isPlusOne).toBe(false);
      expect(detailed.get(3)?.attendeeName).toBe('Jordan Rivera');
      expect(detailed.get(3)?.isPlusOne).toBe(true);
      expect(detailed.get(4)?.attendeeName).toBe('Casey Rivera');
      expect(detailed.get(4)?.isPlusOne).toBe(true);
    });

    it('preserves explicit seatNumbers and deterministically fills gaps for unnumbered or duplicate seats', () => {
      const guests = [
        createMockInvitationCode({ id: 'g-seat-3', guestName: 'Seat Three', seatNumber: 3 }),
        createMockInvitationCode({ id: 'g-unnumbered', guestName: 'Unnumbered One', seatNumber: null }),
        createMockInvitationCode({ id: 'g-dup-3', guestName: 'Duplicate Three', seatNumber: 3 }),
        createMockInvitationCode({ id: 'g-neg', guestName: 'Invalid Seat', seatNumber: 0 }),
      ];

      const map = resolveSeatAssignments(guests, 4);
      expect(map.size).toBe(4);
      expect(map.get(1)?.id).toBe('g-unnumbered');
      expect(map.get(2)?.id).toBe('g-dup-3');
      expect(map.get(3)?.id).toBe('g-seat-3');
      expect(map.get(4)?.id).toBe('g-neg');
    });
  });

  describe('computeSeatPosition', () => {
    it('distributes round table seats radially starting from 12 o-clock (including empty shape fallback)', () => {
      const top = computeSeatPosition({
        shape: '',
        width: 120,
        height: 120,
        capacity: 4,
        seatNumber: 4,
        offset: 18,
      });
      const right = computeSeatPosition({
        shape: 'round',
        width: 120,
        height: 120,
        capacity: 4,
        seatNumber: 1,
        offset: 18,
      });

      expect(top.x).toBeCloseTo(60, 5);
      expect(top.y).toBeCloseTo(-18, 5);
      expect(right.x).toBeCloseTo(138, 5);
      expect(right.y).toBeCloseTo(60, 5);
    });

    it('places head and sweetheart table seats along the single top edge', () => {
      const headSeat = computeSeatPosition({
        shape: 'head',
        width: 240,
        height: 80,
        capacity: 3,
        seatNumber: 2,
        offset: 18,
      });
      const sweetheartSeat = computeSeatPosition({
        shape: 'sweetheart',
        width: 150,
        height: 80,
        capacity: 2,
        seatNumber: 1,
        offset: 18,
      });

      expect(headSeat).toEqual({ x: 120, y: -18 });
      expect(sweetheartSeat).toEqual({ x: 50, y: -18 });
    });

    it('places rectangular and square table seats clockwise across all 4 edges with optional origin offset', () => {
      const eightSeats = Array.from({ length: 8 }, (_, idx) =>
        computeSeatPosition({
          shape: 'rectangular',
          width: 200,
          height: 100,
          capacity: 8,
          seatNumber: idx + 1,
          offset: 18,
        })
      );

      // Top (2 seats: y = -18), Right (2 seats: x = 218), Bottom (2 seats: y = 118), Left (2 seats: x = -18)
      expect(eightSeats.slice(0, 2).map((p) => p.y)).toEqual([-18, -18]);
      expect(eightSeats.slice(2, 4).map((p) => p.x)).toEqual([218, 218]);
      expect(eightSeats.slice(4, 6).map((p) => p.y)).toEqual([118, 118]);
      expect(eightSeats.slice(6, 8).map((p) => p.x)).toEqual([-18, -18]);

      const squareWithOrigin = computeSeatPosition({
        shape: 'square',
        width: 100,
        height: 100,
        capacity: 4,
        seatNumber: 1,
        offset: 10,
        originX: 50,
        originY: 40,
      });
      expect(squareWithOrigin).toEqual({ x: 100, y: 30 });
    });
  });

  describe('party headcount, companion chair allocation, and seat clamping', () => {
    it('projects party size from extraFields.plusOneCount for confirmed RSVPs and plusOneAllocations for pending guests', () => {
      const confirmedZeroPlusOnes = createMockInvitationCode({
        id: 'g-confirmed-solo',
        guestName: 'Solo Confirmed',
        used: true,
        plusOneAllocations: 1,
        extraFields: { attending: true, plusOneCount: 0 },
      });
      const confirmedWithTwoCompanions = createMockInvitationCode({
        id: 'g-confirmed-trio',
        guestName: 'Alex Rivera',
        used: true,
        plusOneAllocations: 2,
        extraFields: {
          attending: true,
          plusOneCount: 2,
          plusOneNames: ['Sam Rivera', 'Casey Rivera'],
        },
      });
      const pendingWithAllocation = createMockInvitationCode({
        id: 'g-pending-couple',
        guestName: 'Pending Primary',
        used: false,
        plusOneAllocations: 1,
        plusOneFirstName: 'Jamie',
        plusOneLastName: 'Lee',
      });
      const declinedGuest = createMockInvitationCode({
        id: 'g-declined',
        guestName: 'Declined Guest',
        used: true,
        plusOneAllocations: 2,
        extraFields: { attending: false, plusOneCount: 2 },
      });

      expect(getGuestPartySize(confirmedZeroPlusOnes)).toBe(1);
      expect(getGuestPartySize(confirmedWithTwoCompanions)).toBe(3);
      expect(getGuestPartySize(pendingWithAllocation)).toBe(2);
      // Declined guest drops all plus-ones (party size 1 only if seated before release)
      expect(getGuestPartySize(declinedGuest)).toBe(1);
      expect(getGuestCompanionNames(declinedGuest)).toEqual([]);
      expect(
        getGuestsHeadcount([
          confirmedZeroPlusOnes,
          confirmedWithTwoCompanions,
          pendingWithAllocation,
        ])
      ).toBe(6);
      expect(getGuestCompanionNames(confirmedWithTwoCompanions)).toEqual([
        'Sam Rivera',
        'Casey Rivera',
      ]);
      expect(getGuestCompanionNames(pendingWithAllocation)).toEqual(['Jamie Lee']);
    });

    it('allocates contiguous companion chairs and clamps seatNumber > capacity into 1..capacity', () => {
      const coupleAtSeat8 = createMockInvitationCode({
        id: 'g-couple-high',
        guestName: 'Jordan Taylor',
        seatNumber: 8,
        plusOneAllocations: 1,
        extraFields: { attending: true, plusOneCount: 1, plusOneNames: ['Morgan Taylor'] },
        used: true,
      });
      const singleAtSeat2 = createMockInvitationCode({
        id: 'g-single-2',
        guestName: 'Riley Chen',
        seatNumber: 2,
        plusOneAllocations: 0,
      });

      const detailed = resolveDetailedSeatAssignments([coupleAtSeat8, singleAtSeat2], 6);
      expect(detailed.size).toBe(3);
      expect(detailed.get(2)?.guest.id).toBe('g-single-2');
      expect(detailed.get(2)?.isCompanion).toBe(false);
      // Couple previously at Seat 8 is clamped into contiguous seats 3..4 within 1..6
      expect(detailed.get(3)?.guest.id).toBe('g-couple-high');
      expect(detailed.get(3)?.isCompanion).toBe(false);
      expect(detailed.get(3)?.displayName).toBe('Jordan Taylor');
      expect(detailed.get(4)?.guest.id).toBe('g-couple-high');
      expect(detailed.get(4)?.isCompanion).toBe(true);
      expect(detailed.get(4)?.displayName).toBe('Morgan Taylor (Jordan Taylor +1)');

      const basicMap = resolveSeatAssignments([coupleAtSeat8, singleAtSeat2], 6);
      expect(Array.from(basicMap.keys()).sort((a, b) => a - b)).toEqual([2, 3, 4]);

      const repacked = repackTableSeatNumbers([coupleAtSeat8, singleAtSeat2], 6);
      expect(repacked.get('g-single-2')).toBe(2);
      expect(repacked.get('g-couple-high')).toBe(3);
    });
  });

  describe('computeScaledTableDimensions (WCAG 2.5.8 target spacing across capacities 1..50)', () => {
    it('preserves user dimensions for zero-capacity landmarks and low-capacity standard tables', () => {
      expect(
        computeScaledTableDimensions({
          shape: 'dance-floor',
          capacity: 0,
          width: 220,
          height: 180,
          rotation: 45,
        })
      ).toEqual({ width: 220, height: 180 });

      expect(
        computeScaledTableDimensions({
          shape: 'round',
          capacity: 8,
          width: 120,
          height: 120,
          rotation: 0,
        })
      ).toEqual({ width: 120, height: 120 });

      expect(
        computeScaledTableDimensions({
          shape: 'rectangular',
          capacity: 8,
          width: 250,
          height: 100,
          rotation: 0,
        })
      ).toEqual({ width: 250, height: 100 });
    });

    it('guarantees >= 24px screen-axis separation across capacities 1..50, shapes, and rotation angles', () => {
      const shapes = ['round', 'rectangular', 'square', 'head', 'sweetheart'] as const;
      const rotations = [0, 15, 30, 45, 60, 90];

      for (const shape of shapes) {
        for (const capacity of [1, 2, 4, 8, 12, 20, 32, 50]) {
          for (const rotation of rotations) {
            const { width, height } = computeScaledTableDimensions({
              shape,
              capacity,
              width: 120,
              height: 100,
              rotation,
            });
            expect(width).toBeGreaterThanOrEqual(120);
            expect(height).toBeGreaterThanOrEqual(100);

            if (capacity < 2) continue;

            const rad = (rotation * Math.PI) / 180;
            const screenPositions = Array.from({ length: capacity }, (_, idx) => {
              const local = computeSeatPosition({
                shape,
                width,
                height,
                capacity,
                seatNumber: idx + 1,
                offset: 18,
              });
              const dx = local.x - width / 2;
              const dy = local.y - height / 2;
              return {
                x: dx * Math.cos(rad) - dy * Math.sin(rad),
                y: dx * Math.sin(rad) + dy * Math.cos(rad),
              };
            });

            for (let i = 0; i < screenPositions.length; i++) {
              for (let j = i + 1; j < screenPositions.length; j++) {
                const distX = Math.abs(screenPositions[i].x - screenPositions[j].x);
                const distY = Math.abs(screenPositions[i].y - screenPositions[j].y);
                expect(Math.max(distX, distY)).toBeGreaterThanOrEqual(24);
              }
            }
          }
        }
      }
    });
  });

  describe('computeTableMinBounds (rotated seat and landmark stage clearance)', () => {
    it('enforces 36px minimums for unrotated guest tables and 0px minimums for unrotated landmarks', () => {
      expect(
        computeTableMinBounds({
          shape: 'round',
          capacity: 8,
          width: 120,
          height: 120,
          rotation: 0,
        })
      ).toEqual({ minX: 36, minY: 36 });

      expect(
        computeTableMinBounds({
          shape: 'rectangular',
          capacity: 8,
          width: 220,
          height: 110,
          rotation: 0,
        })
      ).toEqual({ minX: 36, minY: 36 });

      expect(
        computeTableMinBounds({
          shape: 'head',
          capacity: 4,
          width: 240,
          height: 85,
          rotation: 0,
        })
      ).toEqual({ minX: 36, minY: 36 });

      expect(
        computeTableMinBounds({
          shape: 'dance-floor',
          capacity: 0,
          width: 200,
          height: 200,
          rotation: 0,
        })
      ).toEqual({ minX: 0, minY: 0 });
    });

    it('expands minimum bounds for rotated rectangular guest tables and landmarks so seats and surfaces never clip past 0', () => {
      // 220x110 rectangular table rotated 90 deg: cx=110, cy=55; left seats at dx=-126 rotate to top (-126 - 18 = -144 from cy=55 -> minY = 89)
      const rotatedRectBounds = computeTableMinBounds({
        shape: 'rectangular',
        capacity: 8,
        width: 220,
        height: 110,
        rotation: 90,
      });
      expect(rotatedRectBounds).toEqual({ minX: 36, minY: 89 });

      // Verify every rotated seat center stays >= 18px inside stage when placed at (minX, minY)
      const rad = (90 * Math.PI) / 180;
      for (let s = 1; s <= 8; s++) {
        const local = computeSeatPosition({
          shape: 'rectangular',
          seatNumber: s,
          capacity: 8,
          width: 220,
          height: 110,
          offset: 16,
        });
        const dx = local.x - 110;
        const dy = local.y - 55;
        const stageX = rotatedRectBounds.minX + 110 + dx * Math.cos(rad) - dy * Math.sin(rad);
        const stageY = rotatedRectBounds.minY + 55 + dx * Math.sin(rad) + dy * Math.cos(rad);
        expect(stageX).toBeGreaterThanOrEqual(18);
        expect(stageY).toBeGreaterThanOrEqual(18);
      }

      // Rotated 200x80 bar landmark at 90 deg: cy=40, rotated half-height=100 -> minY = 60, minX = 0
      expect(
        computeTableMinBounds({
          shape: 'bar',
          capacity: 0,
          width: 200,
          height: 80,
          rotation: 90,
        })
      ).toEqual({ minX: 0, minY: 60 });
    });
  });

  describe('repackTableSeatNumbers with tableId scoping', () => {
    it('passes tableId to resolveDetailedSeatAssignments so split-household siblings at other tables do not inflate seat counts', () => {
      const splitHousehold = createMockInvitationCode({
        id: 'g-split',
        guestName: 'Elena Chen',
        tableId: 'tbl-main',
        seatNumber: 4,
        used: true,
        plusOneAllocations: 2,
        members: [
          {
            id: 'm-elena',
            invitationCodeId: 'g-split',
            fullName: 'Elena Chen',
            role: 'PRIMARY',
            tags: [],
            displayOrder: 0,
            tableId: 'tbl-main',
            seatNumber: 4,
          },
          {
            id: 'm-david',
            invitationCodeId: 'g-split',
            fullName: 'David Chen',
            role: 'PARTNER',
            tags: [],
            displayOrder: 1,
            tableId: 'tbl-other',
            seatNumber: 1,
          },
          {
            id: 'm-leo',
            invitationCodeId: 'g-split',
            fullName: 'Leo Chen',
            role: 'CHILD',
            tags: [],
            displayOrder: 2,
            tableId: 'tbl-other',
            seatNumber: 2,
          },
        ],
      });
      const soloAtMain = createMockInvitationCode({
        id: 'g-solo',
        guestName: 'Sam Patel',
        tableId: 'tbl-main',
        seatNumber: 1,
      });

      // With tableId='tbl-main', splitHousehold only occupies 1 seat at tbl-main (capacity 2)
      const repacked = repackTableSeatNumbers([soloAtMain, splitHousehold], 2, 'tbl-main');
      expect(repacked.get('g-solo')).toBe(1);
      expect(repacked.get('g-split')).toBe(2);
    });
  });
});
