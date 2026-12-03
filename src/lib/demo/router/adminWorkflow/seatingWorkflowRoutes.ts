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
    const seatNumber = tableId && typeof body.seatNumber === 'number' ? body.seatNumber : null;
    const plusOneSeatNumbers =
      tableId && Array.isArray(body.plusOneSeatNumbers)
        ? body.plusOneSeatNumbers.filter((n): n is number => typeof n === 'number')
        : [];
    let updatedGuest: InvitationCodeDTO | null = null;
    mutateActiveDataset((current) => {
      const nextGuests = current.guests.map((g) => {
        if (g.id !== guestId) return g;
        const members = buildDemoHouseholdMembersForGuest(g);
        const next: InvitationCodeDTO = {
          ...g,
          tableId,
          seatNumber,
          plusOneSeatNumbers,
          members: members.map((m, mIdx) => ({
            ...m,
            seatNumber: !tableId
              ? null
              : mIdx === 0
                ? seatNumber
                : (plusOneSeatNumbers[mIdx - 1] ?? null),
          })),
        };
        updatedGuest = next;
        return next;
      });
      return { ...current, guests: nextGuests };
    });
    if (!updatedGuest) return jsonResponse({ error: 'Guest not found' }, 404);
    return jsonResponse({ success: true, data: updatedGuest });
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
