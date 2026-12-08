import { pushAuditVersion, toInvitationCodeDto } from '../../dtoMappers';
import {
  buildSeatingCsv,
  buildSeatingMealCountsCsv,
  buildSimplePdfBytes,
  isDemoLandmarkShape,
} from '../../exporters';
import {
  binaryResponse,
  errorJson,
  readJsonBody,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import { synthesizeDemoHouseholdMembersFromInvitations } from '../../seeds';
import type {
  DemoInvitationCodeRecord,
  NormalizedDemoRequest,
  StaticDemoSnapshot,
  StaticDemoStore,
} from '../../types';

export async function handleSeatingWorkflowRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

  // --- Seating Chart Workflows ---
  if (pathname === '/api/admin/seating/assign' && method === 'POST') {
    const body = await readJsonBody(request);
    const snapshotBefore = store.getSnapshot();

    const computePartyChairs = (
      snap: StaticDemoSnapshot,
      inv: DemoInvitationCodeRecord,
    ): number => {
      const rsvps = snap.subEventRsvp.filter((r) => r.invitationCodeId === inv.id);
      if (rsvps.length > 0 && rsvps.every((r) => r.status === 'declined')) {
        return 1;
      }
      const maxRsvpPlusOnes = rsvps.reduce(
        (max, r) => (r.status === 'declined' ? max : Math.max(max, r.plusOneCount ?? 0)),
        0,
      );
      return 1 + Math.max(maxRsvpPlusOnes, inv.plusOneAllocations ?? 0);
    };

    const collectOccupiedSeats = (
      snap: StaticDemoSnapshot,
      tableId: string,
      excludedIds: Set<string>,
    ): Set<number> => {
      const occupied = new Set<number>();
      for (const inv of snap.invitationCode) {
        if (inv.tableId !== tableId || excludedIds.has(inv.id)) continue;
        if (typeof inv.seatNumber === 'number' && inv.seatNumber > 0) {
          occupied.add(inv.seatNumber);
        }
        if (Array.isArray(inv.plusOneSeatNumbers)) {
          for (const s of inv.plusOneSeatNumbers) {
            if (typeof s === 'number' && s > 0) occupied.add(s);
          }
        }
      }
      return occupied;
    };

    const targetTableCheckId =
      typeof body.tableId === 'string' && body.tableId ? body.tableId : null;
    if (targetTableCheckId) {
      const targetTbl = snapshotBefore.seatingTable.find(
        (t) => t.id === targetTableCheckId,
      );
      if (!targetTbl) {
        return errorJson(400, 'Validation Error: Table not found.');
      }
      if (isDemoLandmarkShape(targetTbl.shape) || targetTbl.capacity <= 0) {
        return errorJson(
          400,
          `Validation Error: Cannot assign guests to landmark "${targetTbl.name}".`,
        );
      }
    }

    if (Array.isArray(body.assignments)) {
      for (const raw of body.assignments) {
        if (!raw || typeof raw !== 'object') continue;
        const entryTableId =
          typeof (raw as Record<string, unknown>).tableId === 'string'
            ? ((raw as Record<string, unknown>).tableId as string)
            : '';
        if (!entryTableId) continue;
        const tbl = snapshotBefore.seatingTable.find((t) => t.id === entryTableId);
        if (tbl && (isDemoLandmarkShape(tbl.shape) || tbl.capacity <= 0)) {
          return errorJson(
            400,
            `Validation Error: Cannot assign guests to landmark "${tbl.name}".`,
          );
        }
      }
    }

    const syncMemberSeats = (
      draft: StaticDemoSnapshot,
      inv: DemoInvitationCodeRecord,
      nowIso: string,
    ) => {
      if (!draft.householdMember.some((m) => m.invitationCodeId === inv.id)) {
        draft.householdMember.push(
          ...synthesizeDemoHouseholdMembersFromInvitations([inv], nowIso),
        );
      }
      const linked = draft.householdMember
        .filter((m) => m.invitationCodeId === inv.id)
        .sort((a, b) => a.displayOrder - b.displayOrder);
      if (linked[0]) {
        linked[0].seatNumber = inv.tableId ? inv.seatNumber : null;
        linked[0].updatedAt = nowIso;
      }
      linked.slice(1).forEach((sec, idx) => {
        sec.seatNumber = inv.tableId
          ? (inv.plusOneSeatNumbers[idx] ?? null)
          : null;
        sec.updatedAt = nowIso;
      });
    };

    const result = store.mutate((draft) => {
      const nowIso = new Date().toISOString();

      if (Array.isArray(body.assignments)) {
        const updated: Array<Record<string, unknown>> = [];
        for (const raw of body.assignments) {
          if (!raw || typeof raw !== 'object') continue;
          const entry = raw as Record<string, unknown>;
          const inv = draft.invitationCode.find(
            (i) => i.id === entry.invitationCodeId,
          );
          if (!inv) continue;
          const nextTableId =
            typeof entry.tableId === 'string' && entry.tableId
              ? entry.tableId
              : null;
          inv.tableId = nextTableId;
          inv.seatNumber =
            nextTableId && typeof entry.seatNumber === 'number'
              ? entry.seatNumber
              : null;
          inv.plusOneSeatNumbers =
            nextTableId && Array.isArray(entry.plusOneSeatNumbers)
              ? entry.plusOneSeatNumbers.filter(
                (n): n is number =>
                  typeof n === 'number' && Number.isInteger(n) && n > 0,
              )
              : [];
          syncMemberSeats(draft, inv, nowIso);
          inv.updatedAt = nowIso;
          updated.push(toInvitationCodeDto(draft, inv));
        }
        return {
          kind: 'batch' as const,
          payload: {
            assignedCount: updated.length,
            updatedGuests: updated,
            records: updated,
          },
        };
      }

      if (Array.isArray(body.invitationCodeIds)) {
        const tableId =
          typeof body.tableId === 'string' && body.tableId ? body.tableId : null;
        const batchIds = body.invitationCodeIds.filter(
          (id): id is string => typeof id === 'string',
        );
        const batchSet = new Set(batchIds);
        const updated: Array<Record<string, unknown>> = [];
        const occupied = tableId
          ? collectOccupiedSeats(draft, tableId, batchSet)
          : new Set<number>();
        let nextSeat = 1;
        for (const id of batchIds) {
          const inv = draft.invitationCode.find((i) => i.id === id);
          if (!inv) continue;
          inv.tableId = tableId;
          if (tableId) {
            const needed = computePartyChairs(draft, inv);
            while (occupied.has(nextSeat)) nextSeat += 1;
            inv.seatNumber = nextSeat;
            occupied.add(nextSeat);
            const plusSeats: number[] = [];
            for (let p = 1; p < needed; p += 1) {
              while (occupied.has(nextSeat)) nextSeat += 1;
              plusSeats.push(nextSeat);
              occupied.add(nextSeat);
            }
            inv.plusOneSeatNumbers = plusSeats;
          } else {
            inv.seatNumber = null;
            inv.plusOneSeatNumbers = [];
          }
          syncMemberSeats(draft, inv, nowIso);
          inv.updatedAt = nowIso;
          updated.push(toInvitationCodeDto(draft, inv));
        }
        return {
          kind: 'batch' as const,
          payload: {
            assignedCount: updated.length,
            updatedGuests: updated,
            records: updated,
          },
        };
      }

      const invitationCodeId =
        typeof body.invitationCodeId === 'string' ? body.invitationCodeId : '';
      const inv = draft.invitationCode.find((i) => i.id === invitationCodeId);
      if (!inv) return null;
      const tableId =
        typeof body.tableId === 'string' && body.tableId ? body.tableId : null;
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

      const displacedDtos: Array<Record<string, unknown>> = [];

      if (tableId && (isAttendeeScoped || swapWithSeatNumber !== null) && inv.tableId === tableId) {
        const destSeat = swapWithSeatNumber ?? requestedSeat;
        if (destSeat !== null) {
          const getRecordSeats = (rec: DemoInvitationCodeRecord): number[] => {
            const needed = computePartyChairs(draft, rec);
            const seats: number[] = [];
            const used = new Set<number>();
            if (typeof rec.seatNumber === 'number' && rec.seatNumber > 0) {
              seats.push(rec.seatNumber);
              used.add(rec.seatNumber);
            }
            for (const s of rec.plusOneSeatNumbers || []) {
              if (typeof s === 'number' && s > 0 && !used.has(s)) {
                seats.push(s);
                used.add(s);
              }
            }
            let cand = 1;
            while (seats.length < needed) {
              while (used.has(cand)) cand += 1;
              seats.push(cand);
              used.add(cand);
            }
            return seats;
          };

          const linkedMembers = draft.householdMember
            .filter((m) => m.invitationCodeId === inv.id)
            .sort((a, b) => a.displayOrder - b.displayOrder);
          let sourceSlotIdx = 0;
          if (memberId) {
            const idx = linkedMembers.findIndex((m) => m.id === memberId);
            if (idx >= 0) sourceSlotIdx = idx;
          } else if (companionIndex !== null && companionIndex >= 0) {
            sourceSlotIdx = companionIndex + 1;
          }

          const sourceSeats = getRecordSeats(inv);
          const sourceSeat = sourceSeats[sourceSlotIdx] ?? inv.seatNumber ?? 1;

          let peerInv: DemoInvitationCodeRecord | null = null;
          let peerSlotIdx = -1;
          for (const candidate of draft.invitationCode) {
            if (candidate.tableId !== tableId) continue;
            const cSeats = getRecordSeats(candidate);
            const idx = cSeats.indexOf(destSeat);
            if (idx >= 0) {
              peerInv = candidate;
              peerSlotIdx = idx;
              break;
            }
          }

          if (peerInv && peerInv.id === inv.id && peerSlotIdx >= 0) {
            const nextSeats = [...sourceSeats];
            nextSeats[sourceSlotIdx] = destSeat;
            nextSeats[peerSlotIdx] = sourceSeat;
            inv.seatNumber = nextSeats[0] ?? null;
            inv.plusOneSeatNumbers = nextSeats.slice(1);
            syncMemberSeats(draft, inv, nowIso);
            inv.updatedAt = nowIso;
            pushAuditVersion(draft, 'InvitationCode', inv.id, inv);
            return {
              kind: 'single' as const,
              payload: {
                ...toInvitationCodeDto(draft, inv),
                invitationCode: { ...inv },
                assignedCount: 1,
              },
            };
          }

          if (peerInv && peerInv.id !== inv.id && peerSlotIdx >= 0) {
            const nextSourceSeats = [...sourceSeats];
            nextSourceSeats[sourceSlotIdx] = destSeat;
            const peerSeats = getRecordSeats(peerInv);
            const nextPeerSeats = [...peerSeats];
            nextPeerSeats[peerSlotIdx] = sourceSeat;

            inv.seatNumber = nextSourceSeats[0] ?? null;
            inv.plusOneSeatNumbers = nextSourceSeats.slice(1);
            syncMemberSeats(draft, inv, nowIso);
            inv.updatedAt = nowIso;

            peerInv.seatNumber = nextPeerSeats[0] ?? null;
            peerInv.plusOneSeatNumbers = nextPeerSeats.slice(1);
            syncMemberSeats(draft, peerInv, nowIso);
            peerInv.updatedAt = nowIso;

            pushAuditVersion(draft, 'InvitationCode', inv.id, inv);
            pushAuditVersion(draft, 'InvitationCode', peerInv.id, peerInv);
            const sourceDto = toInvitationCodeDto(draft, inv);
            const peerDto = toInvitationCodeDto(draft, peerInv);
            return {
              kind: 'single' as const,
              payload: {
                ...sourceDto,
                invitationCode: { ...inv },
                assignedCount: 1,
                displacedGuests: [peerDto],
                updatedGuests: [sourceDto, peerDto],
              },
            };
          }

          const nextSourceSeats = [...sourceSeats];
          nextSourceSeats[sourceSlotIdx] = destSeat;
          inv.seatNumber = nextSourceSeats[0] ?? null;
          inv.plusOneSeatNumbers = nextSourceSeats.slice(1);
          syncMemberSeats(draft, inv, nowIso);
          inv.updatedAt = nowIso;
          pushAuditVersion(draft, 'InvitationCode', inv.id, inv);
          return {
            kind: 'single' as const,
            payload: {
              ...toInvitationCodeDto(draft, inv),
              invitationCode: { ...inv },
              assignedCount: 1,
            },
          };
        }
      }

      inv.tableId = tableId;
      if (tableId) {
        if (requestedSeat !== null) {
          for (const peer of draft.invitationCode) {
            if (peer.tableId !== tableId || peer.id === inv.id) continue;
            const primaryCollides = peer.seatNumber === requestedSeat;
            const plusCollides =
              Array.isArray(peer.plusOneSeatNumbers) &&
              peer.plusOneSeatNumbers.includes(requestedSeat);
            if (primaryCollides || plusCollides) {
              if (primaryCollides) peer.seatNumber = null;
              if (plusCollides) {
                peer.plusOneSeatNumbers = peer.plusOneSeatNumbers.filter(
                  (s) => s !== requestedSeat,
                );
              }
              syncMemberSeats(draft, peer, nowIso);
              peer.updatedAt = nowIso;
              displacedDtos.push(toInvitationCodeDto(draft, peer));
            }
          }
        }
        const occupied = collectOccupiedSeats(
          draft,
          tableId,
          new Set([inv.id]),
        );
        if (requestedSeat !== null) {
          inv.seatNumber = requestedSeat;
          occupied.add(requestedSeat);
        } else {
          let seat = 1;
          while (occupied.has(seat)) seat += 1;
          inv.seatNumber = seat;
          occupied.add(seat);
        }

        if (Array.isArray(body.plusOneSeatNumbers)) {
          inv.plusOneSeatNumbers = body.plusOneSeatNumbers.filter(
            (n): n is number =>
              typeof n === 'number' &&
              Number.isInteger(n) &&
              n > 0 &&
              n !== inv.seatNumber,
          );
        } else {
          const plusOneCount = Math.max(0, computePartyChairs(draft, inv) - 1);
          const plusSeats: number[] = [];
          let candidate = 1;
          for (let p = 0; p < plusOneCount; p += 1) {
            while (occupied.has(candidate)) candidate += 1;
            plusSeats.push(candidate);
            occupied.add(candidate);
          }
          inv.plusOneSeatNumbers = plusSeats;
        }
      } else {
        inv.seatNumber = null;
        inv.plusOneSeatNumbers = [];
      }
      syncMemberSeats(draft, inv, nowIso);
      inv.updatedAt = nowIso;
      pushAuditVersion(draft, 'InvitationCode', inv.id, inv);
      const primaryDto = toInvitationCodeDto(draft, inv);
      return {
        kind: 'single' as const,
        payload: {
          ...primaryDto,
          invitationCode: { ...inv },
          assignedCount: 1,
          ...(displacedDtos.length > 0
            ? {
              displacedGuests: displacedDtos,
              updatedGuests: [primaryDto, ...displacedDtos],
            }
            : {}),
        },
      };
    });

    if (!result) {
      return errorJson(404, 'Guest invitation not found');
    }
    return wrapMiddlewareJson(result.payload);
  }

  if (pathname === '/api/admin/seating/auto-assign' && method === 'POST') {
    const body = await readJsonBody(request);
    const includePending = body.includePending !== false;
    const filterGroup =
      typeof body.partyGroup === 'string' && body.partyGroup.trim()
        ? body.partyGroup.trim().toLowerCase()
        : null;
    const filterTags = Array.isArray(body.partyTags)
      ? body.partyTags
        .filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
        .map((t) => t.trim().toLowerCase())
      : [];

    const result = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const guestTables = draft.seatingTable.filter(
        (t) => !t.isSample && !isDemoLandmarkShape(t.shape) && t.capacity > 0,
      );

      const getPartyChairs = (inv: DemoInvitationCodeRecord): number => {
        const rsvps = draft.subEventRsvp.filter((r) => r.invitationCodeId === inv.id);
        const maxRsvpPlusOnes = rsvps.reduce(
          (max, r) =>
            r.status === 'declined' ? max : Math.max(max, r.plusOneCount ?? 0),
          0,
        );
        return 1 + Math.max(maxRsvpPlusOnes, inv.plusOneAllocations ?? 0);
      };

      const isEligible = (inv: DemoInvitationCodeRecord): boolean => {
        if (inv.isSample) {
          return false;
        }
        if (
          inv.partyTags.some(
            (tag) => tag.trim().toLowerCase() === 'address-collection',
          )
        ) {
          return false;
        }
        const rsvps = draft.subEventRsvp.filter((r) => r.invitationCodeId === inv.id);
        if (rsvps.length > 0 && rsvps.every((r) => r.status === 'declined')) {
          return false;
        }
        const isAttending =
          rsvps.some((r) => r.status === 'attending') || Boolean(inv.used);
        if (!includePending && !isAttending) {
          return false;
        }
        if (filterGroup && (inv.partyGroup ?? '').trim().toLowerCase() !== filterGroup) {
          return false;
        }
        if (
          filterTags.length > 0 &&
          !inv.partyTags.some((t) => filterTags.includes(t.trim().toLowerCase()))
        ) {
          return false;
        }
        return true;
      };

      const unseated = draft.invitationCode.filter(
        (i) => !i.tableId && isEligible(i),
      );
      const assignedGuests: Array<Record<string, unknown>> = [];

      for (const guest of unseated) {
        const neededChairs = getPartyChairs(guest);
        for (const table of guestTables) {
          const seatedHere = draft.invitationCode.filter(
            (i) => i.tableId === table.id,
          );
          const usedChairsCount = seatedHere.reduce(
            (sum, i) => sum + getPartyChairs(i),
            0,
          );
          if (usedChairsCount + neededChairs <= table.capacity) {
            const taken = new Set<number>();
            for (const occ of seatedHere) {
              if (typeof occ.seatNumber === 'number') taken.add(occ.seatNumber);
              for (const s of occ.plusOneSeatNumbers ?? []) {
                if (typeof s === 'number') taken.add(s);
              }
            }
            let seat = 1;
            while (taken.has(seat)) seat += 1;
            guest.tableId = table.id;
            guest.seatNumber = seat;
            taken.add(seat);
            const plusSeats: number[] = [];
            for (let p = 1; p < neededChairs; p += 1) {
              while (taken.has(seat)) seat += 1;
              plusSeats.push(seat);
              taken.add(seat);
            }
            guest.plusOneSeatNumbers = plusSeats;
            if (!draft.householdMember.some((m) => m.invitationCodeId === guest.id)) {
              draft.householdMember.push(
                ...synthesizeDemoHouseholdMembersFromInvitations([guest], nowIso),
              );
            }
            const linkedMembers = draft.householdMember
              .filter((m) => m.invitationCodeId === guest.id)
              .sort((a, b) => a.displayOrder - b.displayOrder);
            if (linkedMembers[0]) {
              linkedMembers[0].seatNumber = seat;
              linkedMembers[0].updatedAt = nowIso;
            }
            linkedMembers.slice(1).forEach((sec, idx) => {
              sec.seatNumber = plusSeats[idx] ?? null;
              sec.updatedAt = nowIso;
            });
            guest.updatedAt = nowIso;
            assignedGuests.push(toInvitationCodeDto(draft, guest));
            break;
          }
        }
      }

      const remainingUnassigned = draft.invitationCode.filter(
        (i) => !i.tableId && isEligible(i),
      ).length;
      return {
        assignedCount: assignedGuests.length,
        unassignedCount: remainingUnassigned,
        assignedGuests,
      };
    });

    return wrapMiddlewareJson(result);
  }

  if (pathname === '/api/admin/seating/export' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const format = (searchParams.get('format') || 'csv').toLowerCase();
    const guestTables = snapshot.seatingTable.filter(
      (t) => !t.isSample && !isDemoLandmarkShape(t.shape) && t.capacity > 0,
    );
    const liveInvitations = snapshot.invitationCode.filter((i) => !i.isSample);
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (format === 'pdf') {
      const lines = guestTables.flatMap((t) => {
        const guests = liveInvitations.filter((i) => i.tableId === t.id);
        return [
          `${t.name} (${guests.length}/${t.capacity} seated):`,
          ...guests.map((g) => {
            const po =
              Array.isArray(g.plusOneSeatNumbers) && g.plusOneSeatNumbers.length > 0
                ? ` (+1 seats: ${g.plusOneSeatNumbers.join(', ')})`
                : '';
            return `  Seat ${g.seatNumber ?? '-'}: ${g.guestName}${po}`;
          }),
        ];
      });
      const pdf = buildSimplePdfBytes('Reception Seating Chart', lines);
      return binaryResponse(pdf, 'application/pdf', {
        'Content-Disposition': 'attachment; filename="seating-chart.pdf"',
      });
    }

    if (format === 'place-cards' || format === 'escort-cards') {
      const cardTitle =
        format === 'place-cards'
          ? 'Reception Place Cards'
          : 'Reception Escort Cards';
      const filename =
        format === 'place-cards'
          ? 'seating-place-cards.pdf'
          : 'seating-escort-cards.pdf';
      const lines = guestTables.flatMap((t) => {
        const guests = liveInvitations.filter((i) => i.tableId === t.id);
        return guests.flatMap((g) => {
          const baseLine = `${g.guestName} - ${t.name}, Seat ${g.seatNumber ?? '-'}`;
          const companionSeats = Array.isArray(g.plusOneSeatNumbers)
            ? g.plusOneSeatNumbers
            : [];
          const companionName =
            [g.plusOneFirstName, g.plusOneLastName].filter(Boolean).join(' ') ||
            `${g.guestName} Guest`;
          return [
            baseLine,
            ...companionSeats.map(
              (s) => `${companionName} - ${t.name}, Seat ${s}`,
            ),
          ];
        });
      });
      const pdf = buildSimplePdfBytes(cardTitle, lines);
      return binaryResponse(pdf, 'application/pdf', {
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
    }

    if (format === 'meals' || format === 'meal-counts') {
      const mealCsv = buildSeatingMealCountsCsv(snapshot);
      return binaryResponse(mealCsv, 'text/csv; charset=utf-8', {
        'Content-Disposition': `attachment; filename="seating-meal-counts-${dateStamp}.csv"`,
      });
    }

    const csv = buildSeatingCsv(
      snapshot.seatingTable.filter((t) => !t.isSample),
      liveInvitations,
      snapshot,
    );
    return binaryResponse(csv, 'text/csv; charset=utf-8', {
      'Content-Disposition': `attachment; filename="seating-roster-${dateStamp}.csv"`,
    });
  }

  return null;
}
