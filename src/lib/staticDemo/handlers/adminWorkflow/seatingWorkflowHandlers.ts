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
  DemoHouseholdMemberRecord,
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

    const ensureDemoMembers = (
      draft: StaticDemoSnapshot,
      inv: DemoInvitationCodeRecord,
      nowIso: string,
    ): DemoHouseholdMemberRecord[] => {
      if (!draft.householdMember.some((m) => m.invitationCodeId === inv.id)) {
        draft.householdMember.push(
          ...synthesizeDemoHouseholdMembersFromInvitations([inv], nowIso),
        );
      }
      const linked = draft.householdMember
        .filter((m) => m.invitationCodeId === inv.id)
        .sort((a, b) => a.displayOrder - b.displayOrder);
      for (const m of linked) {
        if (m.tableId === undefined) {
          m.tableId = inv.tableId ?? null;
        }
      }
      return linked;
    };

    const syncInvitationFromMembers = (
      draft: StaticDemoSnapshot,
      inv: DemoInvitationCodeRecord,
      nowIso: string,
    ) => {
      const linked = ensureDemoMembers(draft, inv, nowIso);
      const primary = linked[0];
      const primaryTableId = primary?.tableId ?? null;
      const firstSeated = linked.find((m) => Boolean(m.tableId));
      const nextTableId = primaryTableId ?? firstSeated?.tableId ?? null;
      inv.tableId = nextTableId;
      if (!nextTableId) {
        inv.seatNumber = null;
        inv.plusOneSeatNumbers = [];
      } else {
        inv.seatNumber =
          primary && primary.tableId === nextTableId && typeof primary.seatNumber === 'number'
            ? primary.seatNumber
            : null;
        inv.plusOneSeatNumbers = linked
          .slice(1)
          .filter((m) => m.tableId === nextTableId && typeof m.seatNumber === 'number')
          .map((m) => m.seatNumber as number);
      }
      inv.updatedAt = nowIso;
    };

    const collectOccupiedSeats = (
      snap: StaticDemoSnapshot,
      tableId: string,
      excludedIds: Set<string>,
      excludedMemberId?: string | null,
    ): Set<number> => {
      const occupied = new Set<number>();
      const invitesWithMembers = new Set<string>();
      for (const m of snap.householdMember ?? []) {
        invitesWithMembers.add(m.invitationCodeId);
        if (excludedIds.has(m.invitationCodeId)) continue;
        if (excludedMemberId && m.id === excludedMemberId) continue;
        const inv = snap.invitationCode.find((i) => i.id === m.invitationCodeId);
        const effTableId = m.tableId !== undefined ? m.tableId : (inv?.tableId ?? null);
        if (effTableId === tableId && typeof m.seatNumber === 'number' && m.seatNumber > 0) {
          occupied.add(m.seatNumber);
        }
      }
      for (const inv of snap.invitationCode) {
        if (invitesWithMembers.has(inv.id)) continue;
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
      const linked = ensureDemoMembers(draft, inv, nowIso);
      if (linked[0]) {
        linked[0].tableId = inv.tableId ?? null;
        linked[0].seatNumber = inv.tableId ? inv.seatNumber : null;
        linked[0].updatedAt = nowIso;
      }
      linked.slice(1).forEach((sec, idx) => {
        sec.tableId = inv.tableId ?? null;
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
          if (Array.isArray(entry.memberAssignments) && entry.memberAssignments.length > 0) {
            const linked = ensureDemoMembers(draft, inv, nowIso);
            const byId = new Map(linked.map((m) => [m.id, m]));
            for (const rawMa of entry.memberAssignments) {
              if (!rawMa || typeof rawMa !== 'object') continue;
              const ma = rawMa as Record<string, unknown>;
              const member = typeof ma.memberId === 'string' ? byId.get(ma.memberId) : undefined;
              if (!member) continue;
              const mTableId =
                typeof ma.tableId === 'string' && ma.tableId ? ma.tableId : null;
              member.tableId = mTableId;
              member.seatNumber =
                mTableId && typeof ma.seatNumber === 'number' ? ma.seatNumber : null;
              member.updatedAt = nowIso;
            }
            syncInvitationFromMembers(draft, inv, nowIso);
          } else {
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
          }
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
        const sourceTableId =
          typeof body.sourceTableId === 'string' && body.sourceTableId
            ? body.sourceTableId
            : null;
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
          if (!tableId && sourceTableId) {
            const linked = ensureDemoMembers(draft, inv, nowIso);
            for (const m of linked) {
              if (m.tableId === sourceTableId) {
                m.tableId = null;
                m.seatNumber = null;
                m.updatedAt = nowIso;
              }
            }
            syncInvitationFromMembers(draft, inv, nowIso);
            updated.push(toInvitationCodeDto(draft, inv));
            continue;
          }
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

      if (isAttendeeScoped || (tableId && swapWithSeatNumber !== null)) {
        const linkedMembers = ensureDemoMembers(draft, inv, nowIso);
        let sourceSlotIdx = 0;
        if (memberId) {
          const idx = linkedMembers.findIndex((m) => m.id === memberId);
          if (idx >= 0) sourceSlotIdx = idx;
        } else if (companionIndex !== null && companionIndex >= 0) {
          sourceSlotIdx = companionIndex + 1;
        }
        const targetMember = linkedMembers[sourceSlotIdx];

        if (targetMember) {
          if (!tableId) {
            targetMember.tableId = null;
            targetMember.seatNumber = null;
            targetMember.updatedAt = nowIso;
            syncInvitationFromMembers(draft, inv, nowIso);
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

          // Ensure all invitations currently at target table have materialized members
          for (const candidate of draft.invitationCode) {
            if (candidate.tableId === tableId) {
              ensureDemoMembers(draft, candidate, nowIso);
            }
          }

          const destSeat = swapWithSeatNumber ?? requestedSeat;
          const prevTableId = targetMember.tableId ?? null;
          const prevSeatNumber = targetMember.seatNumber ?? null;

          let assignedSeat = destSeat;
          if (assignedSeat === null) {
            const occupied = collectOccupiedSeats(
              draft,
              tableId,
              new Set(),
              targetMember.id,
            );
            let seat = 1;
            while (occupied.has(seat)) seat += 1;
            assignedSeat = seat;
          }

          const peerMember =
            draft.householdMember.find(
              (m) =>
                m.id !== targetMember.id &&
                m.tableId === tableId &&
                m.seatNumber === assignedSeat,
            ) ?? null;
          const peerInv = peerMember
            ? draft.invitationCode.find((i) => i.id === peerMember.invitationCodeId) ?? null
            : null;

          targetMember.tableId = tableId;
          targetMember.seatNumber = assignedSeat;
          targetMember.updatedAt = nowIso;

          if (peerMember) {
            if (prevTableId === tableId && prevSeatNumber !== null) {
              peerMember.seatNumber = prevSeatNumber;
            } else if (swapWithSeatNumber !== null && prevTableId && prevSeatNumber !== null) {
              peerMember.tableId = prevTableId;
              peerMember.seatNumber = prevSeatNumber;
            } else {
              peerMember.seatNumber = null;
            }
            peerMember.updatedAt = nowIso;
          }

          syncInvitationFromMembers(draft, inv, nowIso);
          pushAuditVersion(draft, 'InvitationCode', inv.id, inv);
          const sourceDto = toInvitationCodeDto(draft, inv);

          if (peerInv && peerInv.id !== inv.id) {
            syncInvitationFromMembers(draft, peerInv, nowIso);
            pushAuditVersion(draft, 'InvitationCode', peerInv.id, peerInv);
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

          return {
            kind: 'single' as const,
            payload: {
              ...sourceDto,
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

      const ensureAutoAssignMembers = (inv: DemoInvitationCodeRecord): DemoHouseholdMemberRecord[] => {
        if (!draft.householdMember.some((m) => m.invitationCodeId === inv.id)) {
          draft.householdMember.push(
            ...synthesizeDemoHouseholdMembersFromInvitations([inv], nowIso),
          );
        }
        const linked = draft.householdMember
          .filter((m) => m.invitationCodeId === inv.id)
          .sort((a, b) => a.displayOrder - b.displayOrder);
        for (const m of linked) {
          if (m.tableId === undefined) {
            m.tableId = inv.tableId ?? null;
          }
        }
        return linked;
      };

      // Materialize members for all live invitations so split occupancy is exact
      for (const inv of draft.invitationCode) {
        if (!inv.isSample) {
          ensureAutoAssignMembers(inv);
        }
      }

      const hasUnseatedMember = (inv: DemoInvitationCodeRecord): boolean => {
        const linked = ensureAutoAssignMembers(inv);
        if (linked.length > 0) {
          return linked.some((m) => !m.tableId);
        }
        return !inv.tableId;
      };

      const unseated = draft.invitationCode.filter(
        (i) => hasUnseatedMember(i) && isEligible(i),
      );
      const assignedGuests: Array<Record<string, unknown>> = [];

      for (const guest of unseated) {
        const linkedMembers = ensureAutoAssignMembers(guest);
        const unseatedMembers = linkedMembers.filter((m) => !m.tableId);
        const neededChairs =
          unseatedMembers.length > 0 ? unseatedMembers.length : getPartyChairs(guest);
        for (const table of guestTables) {
          const membersAtTable = draft.householdMember.filter(
            (m) => m.tableId === table.id,
          );
          const usedChairsCount = membersAtTable.length;
          if (usedChairsCount + neededChairs <= table.capacity) {
            const taken = new Set<number>();
            for (const m of membersAtTable) {
              if (typeof m.seatNumber === 'number' && m.seatNumber > 0) {
                taken.add(m.seatNumber);
              }
            }
            let seat = 1;
            for (const m of unseatedMembers) {
              while (taken.has(seat)) seat += 1;
              m.tableId = table.id;
              m.seatNumber = seat;
              m.updatedAt = nowIso;
              taken.add(seat);
            }
            const primary = linkedMembers[0];
            const firstSeated = linkedMembers.find((m) => Boolean(m.tableId));
            const nextTableId = primary?.tableId ?? firstSeated?.tableId ?? null;
            guest.tableId = nextTableId;
            if (!nextTableId) {
              guest.seatNumber = null;
              guest.plusOneSeatNumbers = [];
            } else {
              guest.seatNumber =
                primary && primary.tableId === nextTableId && typeof primary.seatNumber === 'number'
                  ? primary.seatNumber
                  : null;
              guest.plusOneSeatNumbers = linkedMembers
                .slice(1)
                .filter((m) => m.tableId === nextTableId && typeof m.seatNumber === 'number')
                .map((m) => m.seatNumber as number);
            }
            guest.updatedAt = nowIso;
            assignedGuests.push(toInvitationCodeDto(draft, guest));
            break;
          }
        }
      }

      const remainingUnassigned = draft.invitationCode.filter(
        (i) => hasUnseatedMember(i) && isEligible(i),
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
