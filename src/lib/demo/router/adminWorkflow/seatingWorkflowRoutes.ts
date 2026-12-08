import type { InvitationCodeDTO } from '@/features/registry';
import { buildDemoHouseholdMembersForGuest } from '../../demoSeed';
import {
  getActiveArchetypeDataset,
  mutateActiveDataset,
} from '../../demoStore';
import { isDemoLandmarkShape } from '../entityEngine';
import {
  type DemoRouteContext,
  binaryResponse,
  buildDemoCsv,
  createMinimalPdfBytes,
  jsonResponse,
  parseJsonBody,
} from '../http';
import { isDemoAddressCollectionOnly } from './shared';

export async function handleDemoSeatingWorkflowRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { url, path, method, init, rawInput } = ctx;

  // 9. Seating Assignment, Auto-Assign & Export
  if (path === '/api/admin/seating/assign' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    if (Array.isArray(body.invitationCodeIds)) {
      const targetIds = new Set(
        body.invitationCodeIds.filter((id): id is string => typeof id === 'string'),
      );
      const targetTableId = typeof body.tableId === 'string' ? body.tableId : null;
      const updatedGuests: InvitationCodeDTO[] = [];
      mutateActiveDataset((current) => {
        const occupiedOnTable = new Set<number>(
          targetTableId
            ? current.guests
              .filter((g) => g.tableId === targetTableId && !targetIds.has(g.id))
              .flatMap((g) => [
                ...(typeof g.seatNumber === 'number' ? [g.seatNumber] : []),
                ...(Array.isArray(g.plusOneSeatNumbers) ? g.plusOneSeatNumbers : []),
              ])
            : [],
        );
        let nextSeat = 1;
        const claimSeat = () => {
          while (occupiedOnTable.has(nextSeat)) nextSeat += 1;
          occupiedOnTable.add(nextSeat);
          return nextSeat;
        };
        const nextGuests = current.guests.map((g) => {
          if (!targetIds.has(g.id)) return g;
          const members = buildDemoHouseholdMembersForGuest(g);
          if (!targetTableId) {
            const cleared: InvitationCodeDTO = {
              ...g,
              tableId: null,
              seatNumber: null,
              plusOneSeatNumbers: [],
              members: members.map((m) => ({ ...m, seatNumber: null })),
            };
            updatedGuests.push(cleared);
            return cleared;
          }
          const primarySeat = claimSeat();
          const plusOneCount = Math.max(0, g.plusOneAllocations ?? 0, members.length - 1);
          const plusOneSeatNumbers = Array.from({ length: plusOneCount }, () => claimSeat());
          const assigned: InvitationCodeDTO = {
            ...g,
            tableId: targetTableId,
            seatNumber: primarySeat,
            plusOneSeatNumbers,
            members: members.map((m, mIdx) => ({
              ...m,
              seatNumber: mIdx === 0 ? primarySeat : (plusOneSeatNumbers[mIdx - 1] ?? null),
            })),
          };
          updatedGuests.push(assigned);
          return assigned;
        });
        return { ...current, guests: nextGuests };
      });
      return jsonResponse({ success: true, data: { updatedGuests } });
    }
    if (Array.isArray(body.assignments)) {
      const updates = body.assignments as Array<{
        invitationCodeId?: string;
        tableId?: string | null;
        seatNumber?: number | null;
        plusOneSeatNumbers?: number[];
      }>;
      const updateMap = new Map(
        updates
          .filter((u) => typeof u.invitationCodeId === 'string')
          .map((u) => [u.invitationCodeId as string, u]),
      );
      const updatedGuests: InvitationCodeDTO[] = [];
      mutateActiveDataset((current) => {
        const nextGuests = current.guests.map((g) => {
          const match = updateMap.get(g.id);
          if (!match) return g;
          const nextTableId = match.tableId ?? null;
          const primarySeat = nextTableId ? (match.seatNumber ?? null) : null;
          const compSeats =
            nextTableId && Array.isArray(match.plusOneSeatNumbers)
              ? match.plusOneSeatNumbers.filter((n): n is number => typeof n === 'number')
              : [];
          const members = buildDemoHouseholdMembersForGuest(g);
          const next: InvitationCodeDTO = {
            ...g,
            tableId: nextTableId,
            seatNumber: primarySeat,
            plusOneSeatNumbers: compSeats,
            members: members.map((m, mIdx) => ({
              ...m,
              seatNumber: !nextTableId
                ? null
                : mIdx === 0
                  ? primarySeat
                  : (compSeats[mIdx - 1] ?? null),
            })),
          };
          updatedGuests.push(next);
          return next;
        });
        return { ...current, guests: nextGuests };
      });
      return jsonResponse({ success: true, data: { updatedGuests } });
    }
    const guestId = String(body.invitationCodeId || '');
    const tableId = typeof body.tableId === 'string' ? body.tableId : null;
    const requestedSeat =
      tableId && typeof body.seatNumber === 'number' && body.seatNumber > 0
        ? body.seatNumber
        : null;
    const swapWithSeatNumber =
      tableId && typeof body.swapWithSeatNumber === 'number' && body.swapWithSeatNumber > 0
        ? body.swapWithSeatNumber
        : null;
    const memberId = typeof body.memberId === 'string' ? body.memberId : null;
    const companionIndex =
      typeof body.companionIndex === 'number' ? body.companionIndex : null;
    const isAttendeeScoped =
      body.scope === 'attendee' ||
      Boolean(memberId) ||
      (companionIndex !== null && companionIndex >= 0);

    let updatedGuest: InvitationCodeDTO | null = null;
    const displacedGuests: InvitationCodeDTO[] = [];

    mutateActiveDataset((current) => {
      const target = current.guests.find((g) => g.id === guestId);
      if (!target) return current;

      const syncDemoMembers = (
        guest: InvitationCodeDTO,
        nextTableId: string | null,
        nextPrimary: number | null,
        nextPlusOnes: number[],
      ): InvitationCodeDTO => {
        const members = buildDemoHouseholdMembersForGuest(guest);
        const seatSeq = [nextPrimary, ...nextPlusOnes];
        let seatCursor = 0;
        const nextMembers = members.map((m) => ({
          ...m,
          seatNumber: !nextTableId ? null : (seatSeq[seatCursor++] ?? null),
        }));
        return {
          ...guest,
          tableId: nextTableId,
          seatNumber: nextPrimary,
          plusOneSeatNumbers: nextTableId ? nextPlusOnes : [],
          members: nextMembers,
        };
      };

      const targetTable = tableId
        ? current.seatingTables.find((t) => t.id === tableId)
        : undefined;
      const capacity = targetTable?.capacity ?? 8;

      if (tableId && (isAttendeeScoped || swapWithSeatNumber !== null) && target.tableId === tableId) {
        const destSeat = swapWithSeatNumber ?? requestedSeat;
        if (destSeat !== null) {
          const tableGuests = current.guests.filter((g) => g.tableId === tableId);
          const getSlots = (g: InvitationCodeDTO): number[] => {
            const members = buildDemoHouseholdMembersForGuest(g);
            const attendingCount = Math.max(1, members.length);
            const seats: number[] = [];
            const used = new Set<number>();
            if (typeof g.seatNumber === 'number') {
              seats.push(g.seatNumber);
              used.add(g.seatNumber);
            }
            const plusOnes = Array.isArray(g.plusOneSeatNumbers) ? g.plusOneSeatNumbers : [];
            for (const s of plusOnes) {
              if (typeof s === 'number' && !used.has(s)) {
                seats.push(s);
                used.add(s);
              }
            }
            let candidate = 1;
            while (seats.length < attendingCount) {
              while (used.has(candidate)) candidate += 1;
              seats.push(candidate);
              used.add(candidate);
            }
            return seats;
          };

          const targetMembers = buildDemoHouseholdMembersForGuest(target);
          let sourceSlotIdx = 0;
          if (memberId) {
            const foundIdx = targetMembers.findIndex((m) => m.id === memberId);
            if (foundIdx >= 0) sourceSlotIdx = foundIdx;
          } else if (companionIndex !== null && companionIndex >= 0) {
            sourceSlotIdx = companionIndex + 1;
          }
          const sourceSlots = getSlots(target);
          const sourceSeat = sourceSlots[sourceSlotIdx] ?? target.seatNumber ?? 1;

          // Find occupant of destSeat
          let peerGuest: InvitationCodeDTO | null = null;
          let peerSlotIdx = -1;
          for (const g of tableGuests) {
            const slots = getSlots(g);
            const idx = slots.indexOf(destSeat);
            if (idx >= 0) {
              peerGuest = g;
              peerSlotIdx = idx;
              break;
            }
          }

          if (peerGuest && peerGuest.id === target.id && peerSlotIdx >= 0) {
            const nextSlots = [...sourceSlots];
            nextSlots[sourceSlotIdx] = destSeat;
            nextSlots[peerSlotIdx] = sourceSeat;
            const nextTarget = syncDemoMembers(
              target,
              tableId,
              nextSlots[0] ?? null,
              nextSlots.slice(1),
            );
            updatedGuest = nextTarget;
            return {
              ...current,
              guests: current.guests.map((g) => (g.id === target.id ? nextTarget : g)),
            };
          }

          if (peerGuest && peerGuest.id !== target.id && peerSlotIdx >= 0) {
            const nextSourceSlots = [...sourceSlots];
            nextSourceSlots[sourceSlotIdx] = destSeat;
            const peerSlots = getSlots(peerGuest);
            const nextPeerSlots = [...peerSlots];
            nextPeerSlots[peerSlotIdx] = sourceSeat;
            const nextTarget = syncDemoMembers(
              target,
              tableId,
              nextSourceSlots[0] ?? null,
              nextSourceSlots.slice(1),
            );
            const nextPeer = syncDemoMembers(
              peerGuest,
              tableId,
              nextPeerSlots[0] ?? null,
              nextPeerSlots.slice(1),
            );
            updatedGuest = nextTarget;
            displacedGuests.push(nextPeer);
            return {
              ...current,
              guests: current.guests.map((g) =>
                g.id === target.id ? nextTarget : g.id === peerGuest!.id ? nextPeer : g,
              ),
            };
          }

          const nextSourceSlots = [...sourceSlots];
          nextSourceSlots[sourceSlotIdx] = destSeat;
          const nextTarget = syncDemoMembers(
            target,
            tableId,
            nextSourceSlots[0] ?? null,
            nextSourceSlots.slice(1),
          );
          updatedGuest = nextTarget;
          return {
            ...current,
            guests: current.guests.map((g) => (g.id === target.id ? nextTarget : g)),
          };
        }
      }

      const occupied = new Set<number>();
      const displacedMap = new Map<string, InvitationCodeDTO>();
      if (tableId) {
        for (const g of current.guests) {
          if (g.tableId !== tableId || g.id === guestId) continue;
          const prevPlus = Array.isArray(g.plusOneSeatNumbers) ? g.plusOneSeatNumbers : [];
          const primaryCollides = requestedSeat !== null && g.seatNumber === requestedSeat;
          const plusCollides = requestedSeat !== null && prevPlus.includes(requestedSeat);
          if (primaryCollides || plusCollides) {
            const nextPrimary = primaryCollides ? null : (g.seatNumber ?? null);
            const nextPlus = plusCollides ? prevPlus.filter((s) => s !== requestedSeat) : prevPlus;
            const displaced = syncDemoMembers(g, tableId, nextPrimary, nextPlus);
            displacedMap.set(g.id, displaced);
            displacedGuests.push(displaced);
            if (typeof nextPrimary === 'number') occupied.add(nextPrimary);
            for (const s of nextPlus) occupied.add(s);
          } else {
            if (typeof g.seatNumber === 'number') occupied.add(g.seatNumber);
            for (const s of prevPlus) occupied.add(s);
          }
        }
      }

      const claimSeat = (): number => {
        for (let s = 1; s <= capacity; s += 1) {
          if (!occupied.has(s)) {
            occupied.add(s);
            return s;
          }
        }
        let s = capacity + 1;
        while (occupied.has(s)) s += 1;
        occupied.add(s);
        return s;
      };

      const nextGuests = current.guests.map((g) => {
        if (displacedMap.has(g.id)) return displacedMap.get(g.id)!;
        if (g.id !== guestId) return g;
        if (!tableId) {
          const cleared = syncDemoMembers(g, null, null, []);
          updatedGuest = cleared;
          return cleared;
        }
        const primarySeat =
          requestedSeat !== null && !occupied.has(requestedSeat)
            ? (occupied.add(requestedSeat), requestedSeat)
            : claimSeat();
        const members = buildDemoHouseholdMembersForGuest(g);
        const attendingCount = Math.max(1, members.length);
        const plusOneCount = Math.max(0, attendingCount - 1, g.plusOneAllocations ?? 0);
        const plusOneSeatNumbers = Array.isArray(body.plusOneSeatNumbers)
          ? body.plusOneSeatNumbers.filter(
            (n): n is number => typeof n === 'number' && n !== primarySeat,
          )
          : Array.from({ length: plusOneCount }, () => claimSeat());
        const next = syncDemoMembers(g, tableId, primarySeat, plusOneSeatNumbers);
        updatedGuest = next;
        return next;
      });
      return { ...current, guests: nextGuests };
    });
    if (!updatedGuest) return jsonResponse({ error: 'Guest not found' }, 404);
    const responsePayload =
      displacedGuests.length > 0
        ? {
          ...(updatedGuest as InvitationCodeDTO),
          displacedGuests,
          updatedGuests: [updatedGuest, ...displacedGuests],
        }
        : updatedGuest;
    return jsonResponse({ success: true, data: responsePayload });
  }

  if (path === '/api/admin/seating/auto-assign' && method === 'POST') {
    const assignedGuests: InvitationCodeDTO[] = [];
    let unassignedCount = 0;
    mutateActiveDataset((current) => {
      const guestTables = current.seatingTables.filter((t) => !isDemoLandmarkShape(t.shape));
      const occupiedByTable = new Map<string, Set<number>>();
      for (const table of guestTables) {
        occupiedByTable.set(table.id, new Set<number>());
      }
      for (const g of current.guests) {
        if (g.tableId && occupiedByTable.has(g.tableId)) {
          const set = occupiedByTable.get(g.tableId)!;
          if (typeof g.seatNumber === 'number') set.add(g.seatNumber);
          if (Array.isArray(g.plusOneSeatNumbers)) {
            for (const ps of g.plusOneSeatNumbers) set.add(ps);
          }
        }
      }
      const nextGuests = current.guests.map((g) => {
        if (g.tableId || isDemoAddressCollectionOnly(g.partyTags)) return g;
        const needed = 1 + Math.max(0, g.plusOneAllocations ?? 0);
        const targetTable = guestTables.find((t) => {
          const occupied = occupiedByTable.get(t.id)!;
          return t.capacity - occupied.size >= needed;
        });
        if (!targetTable) {
          unassignedCount += 1;
          return g;
        }
        const occupied = occupiedByTable.get(targetTable.id)!;
        const claim = () => {
          let s = 1;
          while (occupied.has(s)) s += 1;
          occupied.add(s);
          return s;
        };
        const seatNumber = claim();
        const plusOneSeatNumbers = Array.from({ length: needed - 1 }, () => claim());
        const members = buildDemoHouseholdMembersForGuest(g);
        const updated: InvitationCodeDTO = {
          ...g,
          tableId: targetTable.id,
          seatNumber,
          plusOneSeatNumbers,
          members: members.map((m, mIdx) => ({
            ...m,
            seatNumber: mIdx === 0 ? seatNumber : (plusOneSeatNumbers[mIdx - 1] ?? null),
          })),
        };
        assignedGuests.push(updated);
        return updated;
      });
      return { ...current, guests: nextGuests };
    });
    return jsonResponse({
      success: true,
      assignedCount: assignedGuests.length,
      unassignedCount,
      assignedGuests,
      data: {
        assignedCount: assignedGuests.length,
        unassignedCount,
        assignedGuests,
      },
    });
  }

  if (path === '/api/admin/seating/export' && method === 'GET') {
    const dataset = getActiveArchetypeDataset();
    const format = (url.searchParams.get('format') || 'csv').toLowerCase();
    const dateStamp = new Date().toISOString().slice(0, 10);
    const guestTables = dataset.seatingTables.filter(
      (t) => !isDemoLandmarkShape(t.shape) && t.capacity > 0,
    );

    if (format === 'pdf' || format === 'place-cards' || format === 'escort-cards') {
      const title =
        format === 'place-cards'
          ? 'Reception Place Cards'
          : format === 'escort-cards'
            ? 'Reception Escort Cards'
            : 'Reception Seating Chart';
      const lines =
        format === 'escort-cards'
          ? guestTables
            .flatMap((t) =>
              dataset.guests
                .filter((g) => g.tableId === t.id)
                .map(
                  (g) =>
                    `${g.guestName} — ${t.name}${g.seatNumber ? ` (Seat ${g.seatNumber})` : ''}`,
                ),
            )
            .sort((a, b) => a.localeCompare(b))
          : guestTables.flatMap((t) => {
            const seated = dataset.guests
              .filter((g) => g.tableId === t.id)
              .sort((a, b) => (a.seatNumber ?? 999) - (b.seatNumber ?? 999));
            return [
              `${t.name} (${seated.length}/${t.capacity} seated):`,
              ...(seated.length > 0
                ? seated.map((g) => `  Seat ${g.seatNumber ?? '-'}: ${g.guestName}`)
                : ['  (Unassigned Table)']),
            ];
          });
      const pdf = createMinimalPdfBytes(
        title,
        lines.length > 0 ? lines : ['No seated guests yet.'],
      );
      return binaryResponse(pdf, 'application/pdf', `seating-${format}-${dateStamp}.pdf`);
    }

    if (format === 'meals' || format === 'meal-counts') {
      const csv = buildDemoCsv(
        [
          'Table Name',
          'Table Shape',
          'Capacity',
          'Seated Guests',
          'Entree Counts',
          'Dietary Counts',
        ],
        guestTables.map((t) => {
          const seated = dataset.guests.filter((g) => g.tableId === t.id);
          const headcount = seated.reduce(
            (sum, g) => sum + 1 + Math.max(0, g.plusOneAllocations ?? 0),
            0,
          );
          const dietary = seated
            .map((g) => (g.dietaryNotes || '').trim())
            .filter(Boolean)
            .join('; ');
          return [
            t.name,
            t.shape,
            String(t.capacity),
            String(seated.length === 0 ? 0 : headcount),
            seated.length === 0 ? 'None specified' : `Unspecified: ${seated.length}`,
            dietary || 'None',
          ];
        }),
      );
      return binaryResponse(csv, 'text/csv; charset=utf-8', `seating-meal-counts-${dateStamp}.csv`);
    }

    const rows: Array<Array<unknown>> = [];
    for (const table of guestTables) {
      const seated = dataset.guests
        .filter((g) => g.tableId === table.id)
        .sort((a, b) => (a.seatNumber ?? 999) - (b.seatNumber ?? 999));
      if (seated.length === 0) {
        rows.push([
          table.name,
          table.shape,
          String(table.capacity),
          '',
          '(Unassigned Table)',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
        ]);
        continue;
      }
      for (const g of seated) {
        const plusOneSeats = Array.isArray(g.plusOneSeatNumbers)
          ? [...g.plusOneSeatNumbers].sort((a, b) => a - b).join(', ')
          : '';
        rows.push([
          table.name,
          table.shape,
          String(table.capacity),
          g.seatNumber ?? '',
          g.guestName,
          g.dietaryNotes ?? '',
          [g.plusOneFirstName, g.plusOneLastName].filter(Boolean).join(' '),
          plusOneSeats,
          g.used ? 'Attending' : 'Pending',
          '',
          `Unspecified: ${seated.length}`,
          '',
        ]);
      }
    }
    const csv = buildDemoCsv(
      [
        'Table Name',
        'Table Shape',
        'Capacity',
        'Seat Number',
        'Guest Name',
        'Dietary Notes',
        'Plus-One Name',
        'Plus-One Seats',
        'Attendance',
        'Meal Selections',
        'Table Meal Counts',
        'Custom Answers',
      ],
      rows,
    );
    return binaryResponse(csv, 'text/csv; charset=utf-8', `seating-roster-${dateStamp}.csv`);
  }

  return null;
}
