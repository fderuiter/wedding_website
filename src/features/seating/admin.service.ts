import { BaseService } from '@/core/infrastructure/service';
import { BaseRepository } from '@/core/infrastructure/repository';
import {
  SeatingTableDTO,
  SeatingTableInputSchema,
  SeatingTableUpdateInputSchema,
  AutoAssignResultDTO,
} from './schemas';
import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import { Prisma } from '@prisma/client';
import { InvitationCodeDTO } from '@/features/registry';
import { isAddressCollectionTag } from '@/utils/addressCollectionTag';
import {
  repackTableSeatNumbers,
  resolveDetailedSeatAssignments,
} from './seatLayout';
import {
  ALL_SEATING_TABLE_SHAPES,
  getAttendingHouseholdMembersForSeating,
  getDefaultShapeDimensions,
  getGuestAttendanceStatus,
  getGuestPartySize,
  getGuestsHeadcount,
  getHouseholdSeatingProgress,
  isGuestEligibleForSeating,
  isLandmarkTable,
  isLandmarkTableShape,
  syncGuestMemberSeatNumbers,
} from './utils/seatingHelpers';

type BatchSeatAuditAction = 'assignBatch' | 'clearTable' | 'undo' | 'autoAssign' | 'repackSeats';

export interface AssignSeatOptions {
  memberId?: string | null;
  companionIndex?: number | null;
  scope?: 'attendee' | 'household';
  swapWithSeatNumber?: number | null;
}

export interface MemberSeatAssignmentInput {
  memberId: string;
  tableId: string | null;
  seatNumber?: number | null;
}

interface PlannedSeatUpdate {
  guestId: string;
  tableId: string | null;
  seatNumber: number | null;
  plusOneSeatNumbers: number[];
}

interface PartySeatAllocation {
  primarySeat: number | null;
  plusOneSeats: number[];
}

interface SeatTracker {
  usedSeats: Set<number>;
  nextSeat: () => number | null;
  takePartySeats: (partySize: number, preferredStartSeat?: number | null) => number | null;
  allocatePartySeats: (
    partySize: number,
    preferredStartSeat?: number | null,
    preferredPlusOneSeats?: number[]
  ) => PartySeatAllocation;
}

interface TableOccupantRecord {
  id: string;
  guestName?: string | null;
  seatNumber?: number | null;
  plusOneSeatNumbers?: number[] | null;
  used?: boolean | null;
  extraFields?: unknown;
  partyTags?: unknown;
  plusOneAllocations?: number | null;
  plusOneFirstName?: string | null;
  plusOneLastName?: string | null;
  [key: string]: unknown;
}

export interface AutoAssignOptions {
  includePending?: boolean;
  keepHouseholdsIntact?: boolean;
  partyGroup?: string;
  partyTags?: string[];
}

function extractNormalizedPartyGroup(guest: Record<string, unknown>): string | null {
  if (typeof guest.partyGroup !== 'string') return null;
  const trimmed = guest.partyGroup.trim().toLowerCase();
  return trimmed || null;
}

function extractNormalizedPartyTags(guest: Record<string, unknown>): string[] {
  if (!Array.isArray(guest.partyTags)) return [];
  const tags: string[] = [];
  for (const raw of guest.partyTags) {
    if (typeof raw !== 'string') continue;
    const normalized = raw.trim().toLowerCase();
    if (!normalized || isAddressCollectionTag(normalized)) continue;
    if (!tags.includes(normalized)) {
      tags.push(normalized);
    }
  }
  return tags;
}

export class SeatingTableAdminService extends BaseService<SeatingTableDTO> {
  static ENTITY_KEY = 'seating-tables';

  protected override reorderColumn = null;

  static getGuestRelationalInclude(client: any) {
    if (typeof client?.householdMember?.findMany !== 'function') {
      return undefined;
    }
    return {
      members: { orderBy: { displayOrder: 'asc' as const } },
      subEventRsvps: {
        include: {
          memberRsvps: true,
          subEvent: { select: { id: true, title: true, mealOptions: true } },
        },
      },
    };
  }

  static async hydrateTableOccupants<
    T extends { id?: string; invitationCodes?: any[]; householdMembers?: any[] },
  >(
    client: any,
    tables: T[],
    options?: {
      guestFilter?: (guest: any) => boolean;
    }
  ): Promise<Array<Omit<T, 'householdMembers'>>> {
    if (!Array.isArray(tables) || tables.length === 0) {
      return [];
    }

    const guestFilter = options?.guestFilter;
    const knownById = new Map<string, any>();

    for (const table of tables) {
      if (!table) continue;
      for (const ic of table.invitationCodes || []) {
        if (ic?.id && !knownById.has(ic.id)) {
          knownById.set(ic.id, ic);
        }
      }
      if (Array.isArray(table.householdMembers)) {
        for (const hm of table.householdMembers) {
          const inlineIc = hm?.invitationCode;
          if (inlineIc?.id && !knownById.has(inlineIc.id)) {
            knownById.set(inlineIc.id, inlineIc);
          }
        }
      }
    }

    const missingIds = new Set<string>();
    for (const table of tables) {
      if (!table || !Array.isArray(table.householdMembers)) continue;
      for (const hm of table.householdMembers) {
        const id =
          typeof hm?.invitationCodeId === 'string' && hm.invitationCodeId.length > 0
            ? hm.invitationCodeId
            : typeof hm?.invitationCode?.id === 'string' && hm.invitationCode.id.length > 0
              ? hm.invitationCode.id
              : null;
        if (id && !knownById.has(id)) {
          missingIds.add(id);
        }
      }
    }

    if (missingIds.size > 0 && typeof client?.invitationCode?.findMany === 'function') {
      const relInclude = SeatingTableAdminService.getGuestRelationalInclude(client);
      const fetched = await client.invitationCode.findMany({
        where: { id: { in: Array.from(missingIds) } },
        ...(relInclude ? { include: relInclude } : {}),
      });
      for (const ic of fetched || []) {
        if (ic?.id) {
          knownById.set(ic.id, ic);
        }
      }
    }

    return tables.map((table) => {
      if (!table) {
        return table as Omit<T, 'householdMembers'>;
      }
      const { householdMembers, ...tableWithoutMembers } = table;
      const hasMembers = Array.isArray(householdMembers) && householdMembers.length > 0;

      if (!Array.isArray(table.invitationCodes) && !hasMembers) {
        return tableWithoutMembers as Omit<T, 'householdMembers'>;
      }

      const byId = new Map<string, any>();
      for (const ic of table.invitationCodes || []) {
        if (ic?.id && (!guestFilter || guestFilter(ic))) {
          byId.set(ic.id, ic);
        }
      }

      if (hasMembers) {
        for (const hm of householdMembers) {
          const inlineIc = hm?.invitationCode;
          const id =
            typeof hm?.invitationCodeId === 'string' && hm.invitationCodeId.length > 0
              ? hm.invitationCodeId
              : typeof inlineIc?.id === 'string' && inlineIc.id.length > 0
                ? inlineIc.id
                : null;
          const resolved = (id ? knownById.get(id) : null) ?? inlineIc ?? null;
          if (resolved?.id && !byId.has(resolved.id) && (!guestFilter || guestFilter(resolved))) {
            byId.set(resolved.id, resolved);
          }
        }
      }

      return {
        ...tableWithoutMembers,
        invitationCodes: Array.from(byId.values()),
      } as Omit<T, 'householdMembers'>;
    });
  }

  constructor() {
    super(new BaseRepository<SeatingTableDTO>('seatingTable'), 'SeatingTable', {
      createSchema: SeatingTableInputSchema,
      updateSchema: SeatingTableUpdateInputSchema,
    });
    const relInclude = SeatingTableAdminService.getGuestRelationalInclude(this.repo.client);
    this.defaultQueryArgs = {
      include: {
        invitationCodes: {
          orderBy: { seatNumber: 'asc' },
          ...(relInclude ? { include: relInclude } : {}),
        },
        ...(relInclude
          ? {
            householdMembers: {
              orderBy: { seatNumber: 'asc' },
              select: { invitationCodeId: true },
            },
          }
          : {}),
      },
    };
  }

  override async findMany(args?: any): Promise<SeatingTableDTO[]> {
    const tables = await super.findMany(args);
    return SeatingTableAdminService.hydrateTableOccupants(
      this.repo.client,
      tables as any[]
    ) as Promise<SeatingTableDTO[]>;
  }

  override async findById(id: string): Promise<SeatingTableDTO | null> {
    const table = await super.findById(id);
    if (!table) {
      return null;
    }
    const [hydrated] = await SeatingTableAdminService.hydrateTableOccupants(
      this.repo.client,
      [table as any]
    );
    return hydrated as SeatingTableDTO;
  }

  private resolveAttendingTargetMember(
    attendingMembers: ReturnType<typeof getAttendingHouseholdMembersForSeating>,
    options?: Pick<AssignSeatOptions, 'memberId' | 'companionIndex'>
  ) {
    const requestedMemberId =
      typeof options?.memberId === 'string' ? options.memberId.trim() : '';
    if (requestedMemberId) {
      const matched = attendingMembers.find((m) => m.id === requestedMemberId);
      if (!matched?.id) {
        throw new Error(
          'Validation Error: Requested attendee does not belong to the attending household roster.'
        );
      }
      return { ...matched, id: matched.id };
    }

    const targetMember =
      typeof options?.companionIndex === 'number'
        ? attendingMembers[options.companionIndex === -1 ? 0 : options.companionIndex + 1]
        : attendingMembers[0];

    if (!targetMember?.id) {
      throw new Error('Validation Error: Seated attendee not found.');
    }

    return { ...targetMember, id: targetMember.id };
  }

  private computeSyncedInvitationLegacyFields(
    guest: any,
    allMembers: Array<{ id?: string; tableId?: string | null; seatNumber?: number | null; displayOrder?: number | null; [key: string]: unknown }>
  ): {
    tableId: string | null;
    seatNumber: number | null;
    plusOneSeatNumbers: number[];
  } {
    const attendingMembers = getAttendingHouseholdMembersForSeating({
      ...guest,
      members: allMembers,
    });
    const seatedAttending = attendingMembers.filter(
      (m) => typeof m.tableId === 'string' && m.tableId.length > 0
    );
    if (seatedAttending.length === 0) {
      return { tableId: null, seatNumber: null, plusOneSeatNumbers: [] };
    }
    const primaryMember = attendingMembers[0];
    const syncedTableId =
      typeof primaryMember?.tableId === 'string' && primaryMember.tableId.length > 0
        ? primaryMember.tableId
        : (seatedAttending[0].tableId as string);
    const sameTableMembers = attendingMembers.filter((m) => m.tableId === syncedTableId);
    const primarySeat =
      primaryMember?.tableId === syncedTableId
        ? (typeof primaryMember.seatNumber === 'number' ? primaryMember.seatNumber : null)
        : (typeof sameTableMembers[0]?.seatNumber === 'number' ? sameTableMembers[0].seatNumber : null);
    const plusOneSeatNumbers = attendingMembers
      .slice(1)
      .filter(
        (m) =>
          m.tableId === syncedTableId &&
          typeof m.seatNumber === 'number' &&
          Number.isInteger(m.seatNumber) &&
          m.seatNumber >= 1
      )
      .map((m) => m.seatNumber as number);
    return {
      tableId: syncedTableId,
      seatNumber: primarySeat,
      plusOneSeatNumbers,
    };
  }

  private async persistMemberTableSeats(
    client: any,
    rows: Array<{ id: string; tableId: string | null; seatNumber: number | null }>
  ): Promise<void> {
    if (rows.length === 0) return;
    if (typeof client?.$executeRaw === 'function') {
      const hmTable = Prisma.raw(qualifyPostgresTable('HouseholdMember'));
      const valueRows = rows.map(
        (r) => Prisma.sql`(${r.id}::text, ${r.tableId}::text, ${r.seatNumber}::integer)`
      );
      await client.$executeRaw(Prisma.sql`
        UPDATE ${hmTable} AS hm
        SET "tableId" = v."tableId", "seatNumber" = v."seatNumber", "updatedAt" = NOW()
        FROM (VALUES ${Prisma.join(valueRows, ', ')}) AS v("id", "tableId", "seatNumber")
        WHERE hm."id" = v."id"
      `);
      return;
    }
    if (typeof client?.householdMember?.update === 'function') {
      for (const row of rows) {
        await client.householdMember.update({
          where: { id: row.id },
          data: { tableId: row.tableId, seatNumber: row.seatNumber },
        });
      }
    }
  }

  private getGuestRelationalInclude(client: any) {
    return SeatingTableAdminService.getGuestRelationalInclude(client);
  }

  private async syncHouseholdMemberSeatsForBatch(
    client: any,
    updates: PlannedSeatUpdate[],
    guestById: Map<string, any>,
    sourceTableId?: string
  ): Promise<void> {
    if (updates.length === 0 || typeof client?.householdMember?.findMany !== 'function') {
      return;
    }

    const clearedGuestIds = updates
      .filter((u) => u.tableId === null)
      .map((u) => u.guestId);
    if (clearedGuestIds.length > 0 && typeof client.householdMember.updateMany === 'function') {
      await client.householdMember.updateMany({
        where: {
          invitationCodeId: { in: clearedGuestIds },
          ...(sourceTableId ? { tableId: sourceTableId } : {}),
        },
        data: { tableId: null, seatNumber: null },
      });
    }

    const assignedUpdates = updates.filter((u) => u.tableId !== null);
    if (assignedUpdates.length === 0) {
      return;
    }

    const assignedGuestIds = assignedUpdates.map((u) => u.guestId);
    const existingMembers = await client.householdMember.findMany({
      where: { invitationCodeId: { in: assignedGuestIds } },
      orderBy: { displayOrder: 'asc' },
    });
    if (!Array.isArray(existingMembers) || existingMembers.length === 0) {
      return;
    }

    const membersByInvite = new Map<string, any[]>();
    for (const m of existingMembers) {
      const list = membersByInvite.get(m.invitationCodeId) ?? [];
      list.push(m);
      membersByInvite.set(m.invitationCodeId, list);
    }

    const memberSeatRows: Array<{ id: string; tableId: string | null; seatNumber: number | null }> = [];
    for (const upd of assignedUpdates) {
      const allMembers = membersByInvite.get(upd.guestId) ?? [];
      if (allMembers.length === 0) continue;
      const guestObj = {
        ...(guestById.get(upd.guestId) || {}),
        members: allMembers,
      };
      const attendingMembers = getAttendingHouseholdMembersForSeating(guestObj);
      const seatSequence: Array<number | null> = [
        upd.seatNumber,
        ...upd.plusOneSeatNumbers,
      ];
      const seatByMemberId = new Map<string, number | null>();
      attendingMembers.forEach((m, idx) => {
        if (m.id) {
          seatByMemberId.set(m.id, seatSequence[idx] ?? null);
        }
      });

      for (const m of allMembers) {
        if (!m.id) continue;
        const isAttending = seatByMemberId.has(m.id);
        const desiredTableId = isAttending ? upd.tableId : null;
        const desiredSeat = isAttending ? seatByMemberId.get(m.id)! : null;
        if ((m.seatNumber ?? null) !== desiredSeat || (m.tableId ?? null) !== desiredTableId) {
          memberSeatRows.push({ id: m.id, tableId: desiredTableId, seatNumber: desiredSeat });
        }
      }
    }

    await this.persistMemberTableSeats(client, memberSeatRows);
  }

  private async loadGuestsByIds(
    client: any,
    uniqueIds: string[]
  ): Promise<{ targetGuests: any[]; guestById: Map<string, any> }> {
    const relInclude = this.getGuestRelationalInclude(client);
    const targetGuests = await client.invitationCode.findMany({
      where: { id: { in: uniqueIds } },
      ...(relInclude ? { include: relInclude } : {}),
    });

    if (!targetGuests || targetGuests.length !== uniqueIds.length) {
      throw new Error('Validation Error: One or more guests not found.');
    }

    const guestById = new Map<string, any>(targetGuests.map((g: any) => [g.id, g]));
    return { targetGuests, guestById };
  }

  private async loadOptionalGuestById(client: any, guestId: string): Promise<any | null> {
    const relInclude = this.getGuestRelationalInclude(client);
    if (typeof client?.invitationCode?.findUnique === 'function') {
      const found = await client.invitationCode.findUnique({
        where: { id: guestId },
        ...(relInclude ? { include: relInclude } : {}),
      });
      if (found && (!found.id || found.id === guestId)) return found;
    }
    if (typeof client?.invitationCode?.findMany === 'function') {
      const rows = await client.invitationCode.findMany({
        where: { id: { in: [guestId] } },
        ...(relInclude ? { include: relInclude } : {}),
      });
      if (Array.isArray(rows) && rows.length > 0) {
        const matched = rows.find((r: any) => r?.id === guestId);
        if (matched) return matched;
      }
    }
    return null;
  }

  private async findTableWithOccupants(client: any, tableId: string): Promise<any> {
    const relInclude = this.getGuestRelationalInclude(client);
    const table = await client.seatingTable.findUnique({
      where: { id: tableId },
      include: {
        invitationCodes: relInclude ? { include: relInclude } : true,
        ...(relInclude
          ? {
            householdMembers: {
              orderBy: { seatNumber: 'asc' as const },
              select: { invitationCodeId: true },
            },
          }
          : {}),
      },
    });

    if (!table) {
      throw new Error('Validation Error: Table not found.');
    }

    const [hydrated] = await SeatingTableAdminService.hydrateTableOccupants(client, [table]);
    return hydrated;
  }

  private filterOtherOccupantsAndAssertCapacity(
    table:
      | {
        id?: string;
        name: string;
        shape?: string | null;
        capacity: number;
        invitationCodes?: TableOccupantRecord[] | null;
      }
      | null
      | undefined,
    excludedGuestIds: Set<string>,
    incomingHeadcount: number
  ): TableOccupantRecord[] {
    if (!table) {
      throw new Error('Validation Error: Table not found.');
    }

    if (isLandmarkTable(table)) {
      throw new Error(
        `Validation Error: Cannot assign guests to landmark "${table.name}".`
      );
    }

    const otherOccupants = (table.invitationCodes || []).filter(
      (ic) => !excludedGuestIds.has(ic.id)
    );
    const existingHeadcount = getGuestsHeadcount(otherOccupants, table.id);
    if (existingHeadcount + incomingHeadcount > table.capacity) {
      throw new Error(
        `Validation Error: Table "${table.name}" has reached its maximum capacity of ${table.capacity}.`
      );
    }

    return otherOccupants;
  }

  private createSeatTracker(
    occupants: TableOccupantRecord[],
    capacity: number,
    tableId?: string | null
  ): SeatTracker {
    const usedSeats = new Set<number>();
    const safeCap = Math.max(1, Number(capacity) || 1);

    if (occupants && occupants.length > 0) {
      const resolved = resolveDetailedSeatAssignments(
        occupants as unknown as InvitationCodeDTO[],
        safeCap,
        tableId
      );
      resolved.forEach((_entry, seatNum) => {
        if (seatNum >= 1 && seatNum <= safeCap) {
          usedSeats.add(seatNum);
        }
      });

      for (const occ of occupants) {
        if (
          typeof occ.seatNumber === 'number' &&
          occ.seatNumber >= 1 &&
          occ.seatNumber <= safeCap
        ) {
          usedSeats.add(occ.seatNumber);
        }
        if (Array.isArray(occ.plusOneSeatNumbers)) {
          for (const s of occ.plusOneSeatNumbers) {
            if (typeof s === 'number' && s >= 1 && s <= safeCap) {
              usedSeats.add(s);
            }
          }
        }
        if (Array.isArray((occ as any).members)) {
          for (const m of (occ as any).members) {
            if (typeof m?.seatNumber === 'number' && m.seatNumber >= 1 && m.seatNumber <= safeCap) {
              usedSeats.add(m.seatNumber);
            }
          }
        }
      }
    }

    const allocatePartySeats = (
      rawPartySize: number,
      preferredStartSeat?: number | null,
      preferredPlusOneSeats?: number[]
    ): PartySeatAllocation => {
      const partySize = Math.max(1, Math.floor(rawPartySize || 1));
      const plusOneCount = partySize - 1;

      // 1. Honor preferredStartSeat if valid in 1..safeCap
      if (
        typeof preferredStartSeat === 'number' &&
        Number.isInteger(preferredStartSeat) &&
        preferredStartSeat >= 1 &&
        preferredStartSeat <= safeCap &&
        !usedSeats.has(preferredStartSeat)
      ) {
        if (Array.isArray(preferredPlusOneSeats) && preferredPlusOneSeats.length >= plusOneCount) {
          const validPreferredCompanions: number[] = [];
          const candidateSet = new Set<number>([preferredStartSeat]);
          for (const s of preferredPlusOneSeats) {
            if (
              validPreferredCompanions.length < plusOneCount &&
              typeof s === 'number' &&
              Number.isInteger(s) &&
              s >= 1 &&
              s <= safeCap &&
              !usedSeats.has(s) &&
              !candidateSet.has(s)
            ) {
              candidateSet.add(s);
              validPreferredCompanions.push(s);
            }
          }
          if (validPreferredCompanions.length === plusOneCount) {
            usedSeats.add(preferredStartSeat);
            for (const s of validPreferredCompanions) usedSeats.add(s);
            return {
              primarySeat: preferredStartSeat,
              plusOneSeats: validPreferredCompanions,
            };
          }
        }

        if (preferredStartSeat + partySize - 1 <= safeCap) {
          let allFree = true;
          for (let offset = 0; offset < partySize; offset++) {
            if (usedSeats.has(preferredStartSeat + offset)) {
              allFree = false;
              break;
            }
          }
          if (allFree) {
            const plusOneSeats: number[] = [];
            usedSeats.add(preferredStartSeat);
            for (let offset = 1; offset < partySize; offset++) {
              const s = preferredStartSeat + offset;
              usedSeats.add(s);
              plusOneSeats.push(s);
            }
            return { primarySeat: preferredStartSeat, plusOneSeats };
          }
        }

        // Claim preferred primary seat and fill remaining companions from open seats
        const openSeats: number[] = [];
        for (let s = 1; s <= safeCap && openSeats.length < plusOneCount; s++) {
          if (s !== preferredStartSeat && !usedSeats.has(s)) {
            openSeats.push(s);
          }
        }
        if (openSeats.length === plusOneCount) {
          usedSeats.add(preferredStartSeat);
          for (const s of openSeats) usedSeats.add(s);
          return { primarySeat: preferredStartSeat, plusOneSeats: openSeats };
        }
      }

      // 2. Prefer a contiguous block of `partySize` open seats within 1..safeCap
      if (partySize <= safeCap) {
        for (let start = 1; start <= safeCap - partySize + 1; start++) {
          let fits = true;
          for (let offset = 0; offset < partySize; offset++) {
            if (usedSeats.has(start + offset)) {
              fits = false;
              break;
            }
          }
          if (fits) {
            const plusOneSeats: number[] = [];
            usedSeats.add(start);
            for (let offset = 1; offset < partySize; offset++) {
              const s = start + offset;
              usedSeats.add(s);
              plusOneSeats.push(s);
            }
            return { primarySeat: start, plusOneSeats };
          }
        }
      }

      // 3. Fallback: reserve the lowest `partySize` open seats in 1..safeCap
      const chosen: number[] = [];
      for (let i = 1; i <= safeCap && chosen.length < partySize; i++) {
        if (!usedSeats.has(i)) {
          chosen.push(i);
        }
      }
      if (chosen.length === 0) {
        return { primarySeat: null, plusOneSeats: [] };
      }
      for (const s of chosen) {
        usedSeats.add(s);
      }
      return {
        primarySeat: chosen[0],
        plusOneSeats: chosen.slice(1),
      };
    };

    const takePartySeats = (
      rawPartySize: number,
      preferredStartSeat?: number | null
    ): number | null => allocatePartySeats(rawPartySize, preferredStartSeat).primarySeat;

    const nextSeat = (): number | null => allocatePartySeats(1).primarySeat;

    return { usedSeats, nextSeat, takePartySeats, allocatePartySeats };
  }

  private async bulkUpdateInvitationCodeSeats(
    client: any,
    updates: PlannedSeatUpdate[]
  ): Promise<void> {
    if (updates.length === 0) {
      return;
    }

    if (typeof client?.$executeRaw === 'function') {
      const rows = updates.map((item) => {
        const plusOneArraySql =
          item.plusOneSeatNumbers.length > 0
            ? Prisma.sql`ARRAY[${Prisma.join(
              item.plusOneSeatNumbers.map((s) => Prisma.sql`${s}::integer`),
              ', '
            )}]::integer[]`
            : Prisma.sql`ARRAY[]::integer[]`;

        return Prisma.sql`(${item.guestId}::text, ${item.tableId}::text, ${item.seatNumber}::integer, ${plusOneArraySql})`;
      });
      const values = Prisma.join(rows, ', ');
      const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));

      const bulkUpdateQuery = Prisma.sql`
        UPDATE ${invitationCodeTable} AS t
        SET
          "tableId" = v."tableId",
          "seatNumber" = v."seatNumber",
          "plusOneSeatNumbers" = v."plusOneSeatNumbers",
          "updatedAt" = NOW()
        FROM (VALUES ${values}) AS v(
          "id",
          "tableId",
          "seatNumber",
          "plusOneSeatNumbers"
        )
        WHERE t."id" = v."id"
      `;

      await client.$executeRaw(bulkUpdateQuery);
      return;
    }

    if (typeof client?.invitationCode?.update === 'function') {
      for (const item of updates) {
        await client.invitationCode.update({
          where: { id: item.guestId },
          data: {
            tableId: item.tableId,
            seatNumber: item.seatNumber,
            plusOneSeatNumbers: item.plusOneSeatNumbers,
          },
        });
      }
    }
  }

  private async applyBatchSeatUpdates(
    client: any,
    updates: PlannedSeatUpdate[],
    guestById: Map<string, any>,
    actionLabel: BatchSeatAuditAction,
    author: string
  ): Promise<any[]> {
    if (updates.length === 0) {
      return [];
    }

    await this.bulkUpdateInvitationCodeSeats(client, updates);
    await this.syncHouseholdMemberSeatsForBatch(client, updates, guestById);

    const auditRecords = updates.map((item) => ({
      entityId: item.guestId,
      data: {
        tableId: item.tableId,
        seatNumber: item.seatNumber,
        ...(item.plusOneSeatNumbers.length > 0
          ? { plusOneSeatNumbers: item.plusOneSeatNumbers }
          : {}),
        action: actionLabel,
      },
    }));

    await createBatchAuditSnapshots('InvitationCode', auditRecords, author, client);

    return updates.map((item) => {
      const merged = {
        ...(guestById.get(item.guestId) || {}),
        id: item.guestId,
        tableId: item.tableId,
        seatNumber: item.seatNumber,
        plusOneSeatNumbers: item.plusOneSeatNumbers,
      };
      return syncGuestMemberSeatNumbers(
        merged,
        item.tableId,
        item.seatNumber,
        item.plusOneSeatNumbers
      );
    });
  }

  protected override async validate(
    data: any,
    client?: any,
    mode: 'create' | 'update' = 'create'
  ): Promise<any> {
    if (data && typeof data === 'object') {
      if (data.name !== undefined) {
        if (typeof data.name !== 'string' || data.name.trim() === '') {
          throw new Error('Validation Error: Table name is required.');
        }
      }
      if (data.shape !== undefined) {
        if (!(ALL_SEATING_TABLE_SHAPES as readonly string[]).includes(data.shape)) {
          throw new Error(
            'Validation Error: Shape must be round, rectangular, square, head, or sweetheart. Landmark shapes (dance-floor, bar, dj, buffet, cake) are also supported.'
          );
        }
      }
      const isLandmark = isLandmarkTableShape(data.shape);
      if (data.capacity !== undefined) {
        const cap = Number(data.capacity);
        if (isLandmark) {
          if (isNaN(cap) || cap !== 0) {
            throw new Error('Validation Error: Landmarks must have 0 capacity.');
          }
        } else if (isNaN(cap) || cap < 1) {
          throw new Error('Validation Error: Capacity must be at least 1.');
        }
      }
    }
    return await super.validate(data, client, mode);
  }

  protected async preSave(data: any, _client?: any, _author?: string): Promise<any> {
    const processed = { ...data };
    if (processed.name && typeof processed.name === 'string') {
      processed.name = processed.name.trim();
    }
    if (isLandmarkTableShape(processed.shape)) {
      processed.capacity = 0;
      const defaults = getDefaultShapeDimensions(processed.shape);
      if (processed.width === undefined) processed.width = defaults.width;
      if (processed.height === undefined) processed.height = defaults.height;
    } else if (processed.capacity !== undefined) {
      processed.capacity = Number(processed.capacity);
    }
    if (processed.x !== undefined) processed.x = Number(processed.x);
    if (processed.y !== undefined) processed.y = Number(processed.y);
    if (processed.width !== undefined) processed.width = Number(processed.width);
    if (processed.height !== undefined) processed.height = Number(processed.height);
    if (processed.rotation !== undefined) processed.rotation = Number(processed.rotation);

    // Remove relations if passed as nested objects in save body
    delete processed.invitationCodes;
    delete processed.householdMembers;

    return processed;
  }

  async update(id: string, data: any, author: string = 'Admin'): Promise<SeatingTableDTO> {
    return this.repo.transaction(async (txRepo) => {
      const client = txRepo.client;
      const validated = await this.validate(data, client, 'update');
      const processedData = await this.preSave(validated, client, author);
      const updatedRecord = await txRepo.update(id, processedData);

      let repackedInvitationCodes: any[] | undefined = (updatedRecord as any)?.invitationCodes;

      if (isLandmarkTableShape(processedData.shape)) {
        await this.clearTableOccupants(client, id, author, 'convertToLandmark');
        repackedInvitationCodes = [];
      } else if (
        processedData.capacity !== undefined &&
        !isLandmarkTableShape(processedData.shape) &&
        Number(processedData.capacity) > 0
      ) {
        const newCapacity = Number(processedData.capacity);
        const relInclude = this.getGuestRelationalInclude(client);
        const queriedOccupants =
          typeof client?.invitationCode?.findMany === 'function'
            ? await client.invitationCode.findMany({
              where: { tableId: id },
              orderBy: { seatNumber: 'asc' },
              ...(relInclude ? { include: relInclude } : {}),
            })
            : undefined;
        const queriedMemberRefs =
          relInclude && typeof client?.householdMember?.findMany === 'function'
            ? await client.householdMember.findMany({
              where: { tableId: id },
              orderBy: { seatNumber: 'asc' },
              select: { invitationCodeId: true },
            })
            : undefined;
        const baseOccupants =
          Array.isArray(queriedOccupants) &&
          (queriedOccupants.length === 0
            ? !Array.isArray(repackedInvitationCodes)
            : queriedOccupants.every((o: any) => o?.tableId === id))
            ? queriedOccupants
            : repackedInvitationCodes;
        let occupants = baseOccupants;
        if (Array.isArray(queriedMemberRefs) && queriedMemberRefs.length > 0) {
          const [hydratedTable] = await SeatingTableAdminService.hydrateTableOccupants(client, [
            {
              id,
              invitationCodes: Array.isArray(baseOccupants) ? baseOccupants : [],
              householdMembers: queriedMemberRefs,
            },
          ]);
          occupants = hydratedTable?.invitationCodes ?? baseOccupants;
        }

        if (Array.isArray(occupants) && occupants.length > 0) {
          const hasRelationalOccupants = occupants.some(
            (occ: any) => Array.isArray(occ?.members) && occ.members.length > 0
          );
          if (hasRelationalOccupants) {
            let maxObservedSeat = newCapacity;
            for (const occ of occupants) {
              if (typeof occ.seatNumber === 'number' && occ.seatNumber > maxObservedSeat) {
                maxObservedSeat = occ.seatNumber;
              }
              if (Array.isArray(occ.plusOneSeatNumbers)) {
                for (const s of occ.plusOneSeatNumbers) {
                  if (typeof s === 'number' && s > maxObservedSeat) maxObservedSeat = s;
                }
              }
              if (Array.isArray(occ.members)) {
                for (const m of occ.members) {
                  if (m?.tableId === id && typeof m.seatNumber === 'number' && m.seatNumber > maxObservedSeat) {
                    maxObservedSeat = m.seatNumber;
                  }
                }
              }
            }

            const detailed = Array.from(
              resolveDetailedSeatAssignments(
                occupants as InvitationCodeDTO[],
                maxObservedSeat,
                id
              ).values()
            ).sort((a, b) => a.seatNumber - b.seatNumber);

            const usedSeats = new Set<number>();
            const overflowing: typeof detailed = [];
            const assignedSeatByKey = new Map<string, number>();
            const seatKeyForEntry = (entry: (typeof detailed)[number]) =>
              entry.memberId ? `m:${entry.memberId}` : `g:${entry.guest.id}:${entry.companionIndex}`;

            for (const entry of detailed) {
              if (entry.seatNumber >= 1 && entry.seatNumber <= newCapacity && !usedSeats.has(entry.seatNumber)) {
                usedSeats.add(entry.seatNumber);
                assignedSeatByKey.set(seatKeyForEntry(entry), entry.seatNumber);
              } else {
                overflowing.push(entry);
              }
            }

            let candidateSeat = 1;
            for (const entry of overflowing) {
              while (usedSeats.has(candidateSeat) && candidateSeat <= newCapacity) {
                candidateSeat++;
              }
              if (candidateSeat <= newCapacity) {
                usedSeats.add(candidateSeat);
                assignedSeatByKey.set(seatKeyForEntry(entry), candidateSeat);
                candidateSeat++;
              }
            }

            const memberSeatRows: Array<{ id: string; tableId: string | null; seatNumber: number | null }> = [];
            const legacyUpdates: PlannedSeatUpdate[] = [];
            const updatedByGuestId = new Map<string, any>();

            for (const occ of occupants) {
              if (Array.isArray(occ.members) && occ.members.length > 0) {
                const hasExplicitMemberTables = occ.members.some(
                  (m: any) => typeof m?.tableId === 'string' && m.tableId.length > 0
                );
                let anyMemberChanged = false;
                const nextMembers = occ.members.map((m: any) => {
                  const effectiveTid = hasExplicitMemberTables
                    ? (typeof m?.tableId === 'string' && m.tableId.length > 0 ? m.tableId : null)
                    : (occ.tableId ?? null);
                  if (effectiveTid !== id || !m?.id) {
                    return m;
                  }
                  const nextSeat = assignedSeatByKey.get(`m:${m.id}`);
                  if (typeof nextSeat === 'number' && nextSeat <= newCapacity && m.seatNumber !== nextSeat) {
                    anyMemberChanged = true;
                    memberSeatRows.push({ id: m.id, tableId: id, seatNumber: nextSeat });
                    return { ...m, tableId: id, seatNumber: nextSeat };
                  }
                  return m;
                });

                if (anyMemberChanged) {
                  const synced = this.computeSyncedInvitationLegacyFields(occ, nextMembers);
                  const prevPlus = Array.isArray(occ.plusOneSeatNumbers) ? occ.plusOneSeatNumbers : [];
                  const legacyChanged =
                    occ.tableId !== synced.tableId ||
                    occ.seatNumber !== synced.seatNumber ||
                    prevPlus.length !== synced.plusOneSeatNumbers.length ||
                    prevPlus.some((s: number, idx: number) => s !== synced.plusOneSeatNumbers[idx]);
                  if (legacyChanged) {
                    legacyUpdates.push({
                      guestId: occ.id,
                      tableId: synced.tableId,
                      seatNumber: synced.seatNumber,
                      plusOneSeatNumbers: synced.plusOneSeatNumbers,
                    });
                  }
                  updatedByGuestId.set(occ.id, {
                    ...occ,
                    tableId: synced.tableId,
                    seatNumber: synced.seatNumber,
                    plusOneSeatNumbers: synced.plusOneSeatNumbers,
                    members: nextMembers,
                  });
                }
              } else {
                const primaryKey = `g:${occ.id}:-1`;
                const nextSeat = assignedSeatByKey.get(primaryKey) ?? occ.seatNumber ?? null;
                const prevPlusOnes: number[] = Array.isArray(occ.plusOneSeatNumbers)
                  ? occ.plusOneSeatNumbers
                  : [];
                const nextPlusOnes: number[] = [];
                for (let idx = 0; idx < prevPlusOnes.length; idx++) {
                  const mapped = assignedSeatByKey.get(`g:${occ.id}:${idx}`);
                  if (typeof mapped === 'number' && mapped >= 1 && mapped <= newCapacity && mapped !== nextSeat) {
                    nextPlusOnes.push(mapped);
                  } else if (
                    typeof prevPlusOnes[idx] === 'number' &&
                    prevPlusOnes[idx] >= 1 &&
                    prevPlusOnes[idx] <= newCapacity &&
                    prevPlusOnes[idx] !== nextSeat
                  ) {
                    nextPlusOnes.push(prevPlusOnes[idx]);
                  }
                }
                const plusChanged =
                  nextPlusOnes.length !== prevPlusOnes.length ||
                  nextPlusOnes.some((s, idx) => s !== prevPlusOnes[idx]);
                if (typeof nextSeat === 'number' && nextSeat <= newCapacity && (occ.seatNumber !== nextSeat || plusChanged)) {
                  legacyUpdates.push({
                    guestId: occ.id,
                    tableId: id,
                    seatNumber: nextSeat,
                    plusOneSeatNumbers: nextPlusOnes,
                  });
                  updatedByGuestId.set(occ.id, {
                    ...occ,
                    seatNumber: nextSeat,
                    plusOneSeatNumbers: nextPlusOnes,
                  });
                }
              }
            }

            if (memberSeatRows.length > 0) {
              await this.persistMemberTableSeats(client, memberSeatRows);
            }
            if (legacyUpdates.length > 0) {
              await this.bulkUpdateInvitationCodeSeats(client, legacyUpdates);
              await createBatchAuditSnapshots(
                'InvitationCode',
                legacyUpdates.map((item) => ({
                  entityId: item.guestId,
                  data: {
                    tableId: item.tableId,
                    seatNumber: item.seatNumber,
                    ...(item.plusOneSeatNumbers.length > 0
                      ? { plusOneSeatNumbers: item.plusOneSeatNumbers }
                      : {}),
                    action: 'repackSeats' as const,
                  },
                })),
                author,
                client
              );
            }

            repackedInvitationCodes = occupants
              .map((occ: any) => updatedByGuestId.get(occ.id) ?? occ)
              .sort((a: any, b: any) => (a.seatNumber ?? 999) - (b.seatNumber ?? 999));
          } else {
            const repackedSeats = repackTableSeatNumbers(
              occupants as InvitationCodeDTO[],
              newCapacity
            );
            const guestById = new Map<string, any>(occupants.map((g: any) => [g.id, g]));
            const updates: PlannedSeatUpdate[] = [];

            for (const occ of occupants) {
              const nextSeat = repackedSeats.get(occ.id) ?? occ.seatNumber ?? null;
              const prevPlusOnes: number[] = Array.isArray(occ.plusOneSeatNumbers)
                ? occ.plusOneSeatNumbers
                : [];
              const clampedPlusOnes = prevPlusOnes.filter(
                (s: number) => typeof s === 'number' && s >= 1 && s <= newCapacity && s !== nextSeat
              );
              const plusOnesChanged = clampedPlusOnes.length !== prevPlusOnes.length;
              if (
                typeof nextSeat === 'number' &&
                nextSeat <= newCapacity &&
                (occ.seatNumber !== nextSeat || plusOnesChanged)
              ) {
                updates.push({
                  guestId: occ.id,
                  tableId: id,
                  seatNumber: nextSeat,
                  plusOneSeatNumbers: clampedPlusOnes,
                });
              }
            }

            if (updates.length > 0) {
              await this.applyBatchSeatUpdates(
                client,
                updates,
                guestById,
                'repackSeats',
                author
              );
            }

            const updateLookup = new Map(updates.map((u) => [u.guestId, u]));
            repackedInvitationCodes = occupants
              .map((occ: any) => {
                const upd = updateLookup.get(occ.id);
                if (!upd) return occ;
                const merged = {
                  ...occ,
                  seatNumber: upd.seatNumber,
                  ...(Array.isArray(occ.plusOneSeatNumbers)
                    ? { plusOneSeatNumbers: upd.plusOneSeatNumbers }
                    : {}),
                };
                return syncGuestMemberSeatNumbers(merged, id, upd.seatNumber, upd.plusOneSeatNumbers);
              })
              .sort((a: any, b: any) => (a.seatNumber ?? 999) - (b.seatNumber ?? 999));
          }
        }
      }

      const finalRecord: SeatingTableDTO =
        repackedInvitationCodes !== undefined
          ? ({ ...updatedRecord, invitationCodes: repackedInvitationCodes } as SeatingTableDTO)
          : updatedRecord;

      await this.createSnapshot((finalRecord as any).id || id, finalRecord, author, client);
      return finalRecord;
    });
  }

  private async clearTableOccupants(
    client: any,
    tableId: string,
    author: string = 'Admin',
    actionLabel?: string
  ): Promise<void> {
    const hasRelationalMembers =
      typeof client?.householdMember?.findMany === 'function' &&
      typeof client?.householdMember?.updateMany === 'function';

    const existingAtTable = await client.invitationCode.findMany?.({
      where: { tableId },
    });

    const membersAtTable = hasRelationalMembers
      ? await client.householdMember.findMany({
        where: { tableId },
      })
      : null;

    if (hasRelationalMembers && Array.isArray(membersAtTable) && membersAtTable.length > 0) {
      // Clear ONLY members seated at this table, preserving split household members at other tables
      await client.householdMember.updateMany({
        where: { tableId },
        data: { tableId: null, seatNumber: null },
      });

      const affectedInviteIds = Array.from(
        new Set<string>([
          ...((existingAtTable || []).map((g: any) => g?.id).filter(Boolean) as string[]),
          ...(membersAtTable.map((m: any) => m?.invitationCodeId).filter(Boolean) as string[]),
        ])
      );

      const syncInclude = {
        members: { orderBy: { displayOrder: 'asc' as const } },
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
      };
      const affectedGuests =
        affectedInviteIds.length > 0
          ? await client.invitationCode.findMany({
            where: { id: { in: affectedInviteIds } },
            include: syncInclude,
          })
          : [];

      const affectedUpdates: PlannedSeatUpdate[] = (affectedGuests || []).map((guest: any) => {
        const nextMembers = Array.isArray(guest.members)
          ? guest.members.map((m: any) =>
            m.tableId === tableId ? { ...m, tableId: null, seatNumber: null } : m
          )
          : [];
        const synced = this.computeSyncedInvitationLegacyFields(guest, nextMembers);
        return {
          guestId: guest.id,
          tableId: synced.tableId,
          seatNumber: synced.seatNumber,
          plusOneSeatNumbers: synced.plusOneSeatNumbers,
        };
      });

      await this.bulkUpdateInvitationCodeSeats(client, affectedUpdates);

      if (actionLabel && affectedUpdates.length > 0) {
        const auditRecords = affectedUpdates.map((item) => ({
          entityId: item.guestId,
          data: {
            tableId: item.tableId,
            seatNumber: item.seatNumber,
            ...(item.plusOneSeatNumbers.length > 0
              ? { plusOneSeatNumbers: item.plusOneSeatNumbers }
              : {}),
            action: actionLabel,
          },
        }));
        await createBatchAuditSnapshots('InvitationCode', auditRecords, author, client);
      }
      return;
    }

    const hasPlusOneSeats =
      Array.isArray(existingAtTable) &&
      existingAtTable.some(
        (g: any) =>
          (g?.tableId === undefined || g?.tableId === tableId) &&
          Array.isArray(g?.plusOneSeatNumbers) &&
          g.plusOneSeatNumbers.length > 0
      );

    if (typeof client?.invitationCode?.updateMany === 'function') {
      await client.invitationCode.updateMany({
        where: { tableId },
        data: hasPlusOneSeats
          ? { tableId: null, seatNumber: null, plusOneSeatNumbers: [] }
          : { tableId: null, seatNumber: null },
      });
    }

    if (
      Array.isArray(existingAtTable) &&
      existingAtTable.length > 0 &&
      typeof client?.householdMember?.updateMany === 'function'
    ) {
      const clearedIds = existingAtTable
        .map((g: any) => g?.id)
        .filter((gid: unknown): gid is string => typeof gid === 'string' && gid.length > 0);
      if (clearedIds.length > 0) {
        await client.householdMember.updateMany({
          where: { invitationCodeId: { in: clearedIds } },
          data: { tableId: null, seatNumber: null },
        });
      }
    }

    if (actionLabel && Array.isArray(existingAtTable) && existingAtTable.length > 0) {
      const auditRecords = existingAtTable
        .filter((g: any) => typeof g?.id === 'string' && g.id.length > 0)
        .map((g: any) => ({
          entityId: g.id as string,
          data: {
            tableId: null,
            seatNumber: null,
            ...(Array.isArray(g.plusOneSeatNumbers) && g.plusOneSeatNumbers.length > 0
              ? { plusOneSeatNumbers: [] }
              : {}),
            action: actionLabel,
          },
        }));
      if (auditRecords.length > 0) {
        await createBatchAuditSnapshots('InvitationCode', auditRecords, author, client);
      }
    }
  }

  async delete(id: string, author: string = 'Admin'): Promise<SeatingTableDTO> {
    return this.repo.transaction(async (txRepo) => {
      const client = txRepo.client;
      await this.clearTableOccupants(client, id, author);
      const deletedRecord = await txRepo.delete(id, author);
      return deletedRecord;
    });
  }

  async assignSeat(
    invitationCodeId: string,
    tableId: string | null,
    seatNumber?: number | null,
    author: string = 'Admin',
    options?: AssignSeatOptions
  ) {
    if (!invitationCodeId) {
      throw new Error('Validation Error: Invitation code ID is required.');
    }

    return this.repo.transaction(async (txRepo) => {
      const client = txRepo.client;

      const isAttendeeScoped =
        options?.scope === 'attendee' ||
        Boolean(options?.memberId) ||
        (typeof options?.companionIndex === 'number' && options.companionIndex >= 0);

      if (tableId) {
        const table = await this.findTableWithOccupants(client, tableId);
        const existingAtTable = (table.invitationCodes || []).find(
          (ic: any) => ic.id === invitationCodeId
        );
        const targetGuest =
          existingAtTable || (await this.loadOptionalGuestById(client, invitationCodeId));

        const incomingHeadcount = targetGuest ? getGuestPartySize(targetGuest) : 1;
        const plusOneCount = Math.max(0, incomingHeadcount - 1);

        const requestedSeatInRange =
          typeof seatNumber === 'number' && seatNumber >= 1 && seatNumber <= table.capacity
            ? seatNumber
            : null;
        const requestedSwapSeat =
          typeof options?.swapWithSeatNumber === 'number' &&
          options.swapWithSeatNumber >= 1 &&
          options.swapWithSeatNumber <= table.capacity
            ? options.swapWithSeatNumber
            : null;

        const targetMembers = Array.isArray(targetGuest?.members) ? targetGuest.members : [];
        const hasRelationalTargetMembers = targetMembers.length > 0;

        // Attendee-scoped per-member move or swap (same-table, cross-table, or unseated -> table)
        if (
          (isAttendeeScoped || requestedSwapSeat !== null) &&
          hasRelationalTargetMembers &&
          targetGuest
        ) {
          if (isLandmarkTable(table)) {
            throw new Error(
              `Validation Error: Cannot assign guests to landmark "${table.name}".`
            );
          }

          const attendingMembers = getAttendingHouseholdMembersForSeating(targetGuest);
          const hasExplicitMemberTableIds = attendingMembers.some(
            (m) => typeof m.tableId === 'string' && m.tableId.length > 0
          );
          const targetMember = this.resolveAttendingTargetMember(attendingMembers, options);

          const sourceTableId: string | null = hasExplicitMemberTableIds
            ? (targetMember.tableId ?? null)
            : (targetGuest.tableId ?? null);

          const resolvedTargetSeats = resolveDetailedSeatAssignments(
            (table.invitationCodes || []) as InvitationCodeDTO[],
            table.capacity,
            tableId
          );

          let destSeat = requestedSwapSeat ?? requestedSeatInRange;
          if (destSeat === null) {
            for (let s = 1; s <= table.capacity; s++) {
              if (!resolvedTargetSeats.has(s)) {
                destSeat = s;
                break;
              }
            }
          }

          const destEntry = destSeat !== null ? resolvedTargetSeats.get(destSeat) : undefined;
          const isSourceAtTarget = sourceTableId === tableId;
          const isSwapWithAnother = Boolean(
            destEntry &&
              !(destEntry.guest.id === invitationCodeId && destEntry.memberId === targetMember.id)
          );

          if (destSeat === null) {
            throw new Error(
              `Validation Error: Table "${table.name}" has reached its maximum capacity of ${table.capacity}.`
            );
          }

          if (!isSourceAtTarget && !isSwapWithAnother && resolvedTargetSeats.size + 1 > table.capacity) {
            throw new Error(
              `Validation Error: Table "${table.name}" has reached its maximum capacity of ${table.capacity}.`
            );
          }

          // No-op if already seated at exact same table + seat
          if (
            destEntry &&
            destEntry.guest.id === invitationCodeId &&
            destEntry.memberId === targetMember.id &&
            destEntry.seatNumber === destSeat
          ) {
            return targetGuest;
          }

          const normalizeMembersWithEffectiveTable = (guestObj: any) => {
            const rawList = Array.isArray(guestObj?.members) ? guestObj.members : [];
            const attList = getAttendingHouseholdMembersForSeating(guestObj);
            const hasExplicit = attList.some(
              (m) => typeof m.tableId === 'string' && m.tableId.length > 0
            );
            if (hasExplicit) {
              return rawList.map((m: any) => ({
                ...m,
                tableId: m.tableId ?? null,
              }));
            }
            const legacyPlusOnes: number[] = Array.isArray(guestObj?.plusOneSeatNumbers)
              ? guestObj.plusOneSeatNumbers
              : [];
            const attIndexById = new Map<string, number>();
            attList.forEach((m, idx) => {
              if (m.id) attIndexById.set(m.id, idx);
            });
            return rawList.map((m: any) => {
              const attIdx = m.id ? attIndexById.get(m.id) : undefined;
              if (attIdx === undefined) {
                return { ...m, tableId: null, seatNumber: null };
              }
              const legacySeat =
                attIdx === 0
                  ? (typeof guestObj?.seatNumber === 'number' ? guestObj.seatNumber : null)
                  : (typeof legacyPlusOnes[attIdx - 1] === 'number'
                    ? legacyPlusOnes[attIdx - 1]
                    : null);
              return {
                ...m,
                tableId: guestObj?.tableId ?? null,
                seatNumber: typeof m.seatNumber === 'number' ? m.seatNumber : legacySeat,
              };
            });
          };

          const resolvedSourceSeat = async (): Promise<number | null> => {
            if (isSourceAtTarget) {
              const found = Array.from(resolvedTargetSeats.values()).find(
                (e) => e.guest.id === invitationCodeId && e.memberId === targetMember.id
              );
              return found?.seatNumber ?? targetMember.seatNumber ?? null;
            }
            if (sourceTableId) {
              const sourceTable = await this.findTableWithOccupants(client, sourceTableId);
              const resolvedSource = resolveDetailedSeatAssignments(
                (sourceTable.invitationCodes || []) as InvitationCodeDTO[],
                sourceTable.capacity,
                sourceTableId
              );
              const found = Array.from(resolvedSource.values()).find(
                (e) => e.guest.id === invitationCodeId && e.memberId === targetMember.id
              );
              return found?.seatNumber ?? targetMember.seatNumber ?? null;
            }
            return null;
          };

          const normalizedTargetMembers = normalizeMembersWithEffectiveTable(targetGuest);

          if (destEntry && destEntry.guest.id === invitationCodeId) {
            // Intra-household swap (same-table or cross-table)
            const sourceSeatNum = await resolvedSourceSeat();
            const nextMembers = normalizedTargetMembers.map((m: any) => {
              if (m.id === targetMember.id) {
                return { ...m, tableId, seatNumber: destSeat };
              }
              if (destEntry.memberId && m.id === destEntry.memberId) {
                return { ...m, tableId: sourceTableId, seatNumber: sourceSeatNum };
              }
              return m;
            });

            const memberUpdates: Array<{ id: string; tableId: string | null; seatNumber: number | null }> =
              !hasExplicitMemberTableIds
                ? nextMembers
                  .filter((m: any) => Boolean(m?.id))
                  .map((m: any) => ({
                    id: m.id,
                    tableId: m.tableId ?? null,
                    seatNumber: typeof m.seatNumber === 'number' ? m.seatNumber : null,
                  }))
                : [
                  { id: targetMember.id, tableId, seatNumber: destSeat },
                  ...(destEntry.memberId
                    ? [
                      {
                        id: destEntry.memberId,
                        tableId: sourceTableId,
                        seatNumber: sourceSeatNum,
                      },
                    ]
                    : []),
                ];

            const synced = this.computeSyncedInvitationLegacyFields(targetGuest, nextMembers);
            const updatedGuest = await client.invitationCode.update({
              where: { id: invitationCodeId },
              data: {
                tableId: synced.tableId,
                seatNumber: synced.seatNumber,
                plusOneSeatNumbers: synced.plusOneSeatNumbers,
              },
            });

            await this.persistMemberTableSeats(client, memberUpdates);

            await createAuditSnapshot(
              'InvitationCode',
              invitationCodeId,
              {
                tableId: synced.tableId,
                seatNumber: synced.seatNumber,
                plusOneSeatNumbers: synced.plusOneSeatNumbers,
                memberId: targetMember.id,
                action: 'assignSeat',
              },
              author,
              client
            );

            return {
              ...targetGuest,
              ...updatedGuest,
              tableId: synced.tableId,
              seatNumber: synced.seatNumber,
              plusOneSeatNumbers: synced.plusOneSeatNumbers,
              members: nextMembers,
            };
          }

          if (destEntry && destEntry.guest.id !== invitationCodeId) {
            // Cross-household atomic chair swap (same-table or cross-table)
            if (!sourceTableId) {
              throw new Error(
                'Validation Error: Cannot swap an unseated attendee into an occupied chair.'
              );
            }
            const sourceSeatNum = await resolvedSourceSeat();
            const peerGuest =
              (table.invitationCodes || []).find((ic: any) => ic.id === destEntry.guest.id) ||
              (await this.loadOptionalGuestById(client, destEntry.guest.id));

            const nextSourceMembers = normalizedTargetMembers.map((m: any) =>
              m.id === targetMember.id ? { ...m, tableId, seatNumber: destSeat } : m
            );
            const syncedSource = this.computeSyncedInvitationLegacyFields(
              targetGuest,
              nextSourceMembers
            );

            const peerAttendingMembers = peerGuest
              ? getAttendingHouseholdMembersForSeating(peerGuest)
              : [];
            const peerHasExplicitMemberTableIds = peerAttendingMembers.some(
              (m) => typeof m.tableId === 'string' && m.tableId.length > 0
            );
            const normalizedPeerMembers = normalizeMembersWithEffectiveTable(peerGuest);
            const peerTargetMemberId =
              destEntry.memberId ||
              normalizedPeerMembers[destEntry.isCompanion ? destEntry.companionIndex + 1 : 0]?.id;

            const nextPeerMembers =
              normalizedPeerMembers.length > 0 && peerTargetMemberId
                ? normalizedPeerMembers.map((m: any) =>
                  m.id === peerTargetMemberId
                    ? { ...m, tableId: sourceTableId, seatNumber: sourceSeatNum }
                    : m
                )
                : normalizedPeerMembers;

            const syncedPeer =
              nextPeerMembers.length > 0
                ? this.computeSyncedInvitationLegacyFields(peerGuest, nextPeerMembers)
                : {
                  tableId: sourceTableId,
                  seatNumber: sourceSeatNum,
                  plusOneSeatNumbers: Array.isArray(peerGuest?.plusOneSeatNumbers)
                    ? peerGuest.plusOneSeatNumbers
                    : [],
                };

            const updatedSource = await client.invitationCode.update({
              where: { id: invitationCodeId },
              data: {
                tableId: syncedSource.tableId,
                seatNumber: syncedSource.seatNumber,
                plusOneSeatNumbers: syncedSource.plusOneSeatNumbers,
              },
            });
            const updatedPeer = await client.invitationCode.update({
              where: { id: destEntry.guest.id },
              data: {
                tableId: syncedPeer.tableId,
                seatNumber: syncedPeer.seatNumber,
                plusOneSeatNumbers: syncedPeer.plusOneSeatNumbers,
              },
            });

            const memberUpdates: Array<{ id: string; tableId: string | null; seatNumber: number | null }> =
              !hasExplicitMemberTableIds
                ? nextSourceMembers
                  .filter((m: any) => Boolean(m?.id))
                  .map((m: any) => ({
                    id: m.id,
                    tableId: m.tableId ?? null,
                    seatNumber: typeof m.seatNumber === 'number' ? m.seatNumber : null,
                  }))
                : [{ id: targetMember.id, tableId, seatNumber: destSeat }];
            if (nextPeerMembers.length > 0 && !peerHasExplicitMemberTableIds) {
              for (const pm of nextPeerMembers) {
                if (pm?.id) {
                  memberUpdates.push({
                    id: pm.id,
                    tableId: pm.tableId ?? null,
                    seatNumber: typeof pm.seatNumber === 'number' ? pm.seatNumber : null,
                  });
                }
              }
            } else if (peerTargetMemberId) {
              memberUpdates.push({
                id: peerTargetMemberId,
                tableId: sourceTableId,
                seatNumber: sourceSeatNum,
              });
            }
            await this.persistMemberTableSeats(client, memberUpdates);

            await createAuditSnapshot(
              'InvitationCode',
              invitationCodeId,
              {
                tableId: syncedSource.tableId,
                seatNumber: syncedSource.seatNumber,
                plusOneSeatNumbers: syncedSource.plusOneSeatNumbers,
                memberId: targetMember.id,
                action: 'assignSeat',
              },
              author,
              client
            );
            await createAuditSnapshot(
              'InvitationCode',
              destEntry.guest.id,
              {
                tableId: syncedPeer.tableId,
                seatNumber: syncedPeer.seatNumber,
                plusOneSeatNumbers: syncedPeer.plusOneSeatNumbers,
                memberId: peerTargetMemberId ?? null,
                action: 'assignSeat',
              },
              author,
              client
            );

            const refreshedSource = {
              ...targetGuest,
              ...updatedSource,
              tableId: syncedSource.tableId,
              seatNumber: syncedSource.seatNumber,
              plusOneSeatNumbers: syncedSource.plusOneSeatNumbers,
              members: nextSourceMembers,
            };
            const refreshedPeer = {
              ...(peerGuest || {}),
              ...updatedPeer,
              tableId: syncedPeer.tableId,
              seatNumber: syncedPeer.seatNumber,
              plusOneSeatNumbers: syncedPeer.plusOneSeatNumbers,
              ...(nextPeerMembers.length > 0 ? { members: nextPeerMembers } : {}),
            };

            return {
              ...refreshedSource,
              displacedGuests: [refreshedPeer],
              updatedGuests: [refreshedSource, refreshedPeer],
            };
          }

          // Destination chair is empty: move only this member to (tableId, destSeat)
          const nextMembers = normalizedTargetMembers.map((m: any) =>
            m.id === targetMember.id ? { ...m, tableId, seatNumber: destSeat } : m
          );
          const synced = this.computeSyncedInvitationLegacyFields(targetGuest, nextMembers);

          const updatedGuest = await client.invitationCode.update({
            where: { id: invitationCodeId },
            data: {
              tableId: synced.tableId,
              seatNumber: synced.seatNumber,
              plusOneSeatNumbers: synced.plusOneSeatNumbers,
            },
          });

          const memberUpdates: Array<{ id: string; tableId: string | null; seatNumber: number | null }> =
            !hasExplicitMemberTableIds
              ? nextMembers
                .filter((m: any) => Boolean(m?.id))
                .map((m: any) => ({
                  id: m.id,
                  tableId: m.tableId ?? null,
                  seatNumber: typeof m.seatNumber === 'number' ? m.seatNumber : null,
                }))
              : [{ id: targetMember.id, tableId, seatNumber: destSeat }];

          await this.persistMemberTableSeats(client, memberUpdates);

          await createAuditSnapshot(
            'InvitationCode',
            invitationCodeId,
            {
              tableId: synced.tableId,
              seatNumber: synced.seatNumber,
              plusOneSeatNumbers: synced.plusOneSeatNumbers,
              memberId: targetMember.id,
              action: 'assignSeat',
            },
            author,
            client
          );

          return {
            ...targetGuest,
            ...updatedGuest,
            tableId: synced.tableId,
            seatNumber: synced.seatNumber,
            plusOneSeatNumbers: synced.plusOneSeatNumbers,
            members: nextMembers,
          };
        }

        const requestedMemberId =
          typeof options?.memberId === 'string' ? options.memberId.trim() : '';
        if (requestedMemberId && !hasRelationalTargetMembers && !existingAtTable) {
          throw new Error(
            'Validation Error: Requested attendee does not belong to the attending household roster.'
          );
        }

        // Check table capacity using party headcount, excluding the target guest if already assigned to this table
        const otherOccupants = this.filterOtherOccupantsAndAssertCapacity(
          table,
          new Set([invitationCodeId]),
          incomingHeadcount
        );

        // Legacy non-relational attendee-scoped single-chair move or atomic chair swap on the same table
        if (
          (isAttendeeScoped || requestedSwapSeat !== null) &&
          (existingAtTable || incomingHeadcount === 1)
        ) {
          if (!existingAtTable && incomingHeadcount > 1) {
            throw new Error(
              'Validation Error: Individual attendee moves and swaps must stay on the same table.'
            );
          }

          if (existingAtTable) {
            const destSeat = requestedSwapSeat ?? requestedSeatInRange;
            if (destSeat === null) {
              throw new Error(
                'Validation Error: A valid destination seat number is required for attendee moves or swaps.'
              );
            }

            const resolvedTableSeats = resolveDetailedSeatAssignments(
              (table.invitationCodes || []) as InvitationCodeDTO[],
              table.capacity,
              tableId
            );

            const resolvedEntries = Array.from(resolvedTableSeats.values());
            const sourceEntry = requestedMemberId
              ? resolvedEntries.find(
                (entry) =>
                  entry.guest.id === invitationCodeId && entry.memberId === requestedMemberId
              )
              : typeof options?.companionIndex === 'number'
                ? resolvedEntries.find(
                  (entry) =>
                    entry.guest.id === invitationCodeId &&
                    (options.companionIndex === -1
                      ? !entry.isCompanion
                      : entry.companionIndex === options.companionIndex)
                )
                : resolvedEntries.find(
                  (entry) => entry.guest.id === invitationCodeId && !entry.isCompanion
                );

            if (!sourceEntry) {
              throw new Error(
                requestedMemberId
                  ? 'Validation Error: Requested attendee does not belong to the attending household roster.'
                  : 'Validation Error: Seated attendee not found at this table.'
              );
            }

            const buildSeatListForGuest = (guestId: string, partySize: number): number[] => {
              const slots = new Array<number>(partySize).fill(0);
              for (const entry of resolvedEntries) {
                if (entry.guest.id !== guestId) continue;
                const slotIdx = entry.isCompanion ? entry.companionIndex + 1 : 0;
                if (slotIdx >= 0 && slotIdx < partySize) {
                  slots[slotIdx] = entry.seatNumber;
                }
              }
              return slots;
            };

            const sourceSlotIdx = sourceEntry.isCompanion ? sourceEntry.companionIndex + 1 : 0;
            const sourceSeats = buildSeatListForGuest(invitationCodeId, incomingHeadcount);
            const destEntry = resolvedTableSeats.get(destSeat);

            if (destEntry && destEntry.seatNumber === sourceEntry.seatNumber) {
              const unchangedPrimary = sourceSeats[0] || targetGuest?.seatNumber || null;
              const unchangedPlusOnes = sourceSeats.slice(1).filter((s) => s >= 1);
              return syncGuestMemberSeatNumbers(
                { ...(targetGuest || {}) },
                tableId,
                unchangedPrimary,
                unchangedPlusOnes
              );
            }

            if (destEntry && destEntry.guest.id === invitationCodeId) {
              // Intra-household swap between two members of the same invitation
              const destSlotIdx = destEntry.isCompanion ? destEntry.companionIndex + 1 : 0;
              const nextSourceSeats = [...sourceSeats];
              const tmp = nextSourceSeats[sourceSlotIdx];
              nextSourceSeats[sourceSlotIdx] = nextSourceSeats[destSlotIdx];
              nextSourceSeats[destSlotIdx] = tmp;

              const nextPrimary = nextSourceSeats[0] || null;
              const nextPlusOnes = nextSourceSeats.slice(1).filter((s) => s >= 1);

              const updatedGuest = await client.invitationCode.update({
                where: { id: invitationCodeId },
                data: {
                  tableId,
                  seatNumber: nextPrimary,
                  plusOneSeatNumbers: nextPlusOnes,
                },
              });

              await this.syncHouseholdMemberSeatsForBatch(
                client,
                [
                  {
                    guestId: invitationCodeId,
                    tableId,
                    seatNumber: nextPrimary,
                    plusOneSeatNumbers: nextPlusOnes,
                  },
                ],
                new Map([[invitationCodeId, targetGuest || updatedGuest]])
              );

              await createAuditSnapshot(
                'InvitationCode',
                invitationCodeId,
                {
                  tableId,
                  seatNumber: nextPrimary,
                  plusOneSeatNumbers: nextPlusOnes,
                  action: 'assignSeat',
                },
                author,
                client
              );

              return syncGuestMemberSeatNumbers(
                {
                  ...(targetGuest
                    ? { members: targetGuest.members, subEventRsvps: targetGuest.subEventRsvps }
                    : {}),
                  ...updatedGuest,
                  seatNumber: nextPrimary,
                  plusOneSeatNumbers: nextPlusOnes,
                },
                tableId,
                nextPrimary,
                nextPlusOnes
              );
            }

            if (destEntry && destEntry.guest.id !== invitationCodeId) {
              // Cross-household atomic chair swap on the same table
              const peerGuest = (table.invitationCodes || []).find(
                (ic: any) => ic.id === destEntry.guest.id
              );
              const peerPartySize = peerGuest ? getGuestPartySize(peerGuest) : 1;
              const peerSeats = buildSeatListForGuest(destEntry.guest.id, peerPartySize);
              const peerSlotIdx = destEntry.isCompanion ? destEntry.companionIndex + 1 : 0;

              const nextSourceSeats = [...sourceSeats];
              nextSourceSeats[sourceSlotIdx] = destEntry.seatNumber;
              const nextPeerSeats = [...peerSeats];
              nextPeerSeats[peerSlotIdx] = sourceEntry.seatNumber;

              const nextSourcePrimary = nextSourceSeats[0] || null;
              const nextSourcePlusOnes = nextSourceSeats.slice(1).filter((s) => s >= 1);
              const nextPeerPrimary = nextPeerSeats[0] || null;
              const nextPeerPlusOnes = nextPeerSeats.slice(1).filter((s) => s >= 1);

              const updatedSource = await client.invitationCode.update({
                where: { id: invitationCodeId },
                data: {
                  tableId,
                  seatNumber: nextSourcePrimary,
                  plusOneSeatNumbers: nextSourcePlusOnes,
                },
              });
              const updatedPeer = await client.invitationCode.update({
                where: { id: destEntry.guest.id },
                data: {
                  tableId,
                  seatNumber: nextPeerPrimary,
                  plusOneSeatNumbers: nextPeerPlusOnes,
                },
              });

              await this.syncHouseholdMemberSeatsForBatch(
                client,
                [
                  {
                    guestId: invitationCodeId,
                    tableId,
                    seatNumber: nextSourcePrimary,
                    plusOneSeatNumbers: nextSourcePlusOnes,
                  },
                  {
                    guestId: destEntry.guest.id,
                    tableId,
                    seatNumber: nextPeerPrimary,
                    plusOneSeatNumbers: nextPeerPlusOnes,
                  },
                ],
                new Map([
                  [invitationCodeId, targetGuest || updatedSource],
                  [destEntry.guest.id, peerGuest || updatedPeer],
                ])
              );

              await createAuditSnapshot(
                'InvitationCode',
                invitationCodeId,
                {
                  tableId,
                  seatNumber: nextSourcePrimary,
                  plusOneSeatNumbers: nextSourcePlusOnes,
                  action: 'assignSeat',
                },
                author,
                client
              );
              await createAuditSnapshot(
                'InvitationCode',
                destEntry.guest.id,
                {
                  tableId,
                  seatNumber: nextPeerPrimary,
                  plusOneSeatNumbers: nextPeerPlusOnes,
                  action: 'assignSeat',
                },
                author,
                client
              );

              const refreshedSource = syncGuestMemberSeatNumbers(
                {
                  ...(targetGuest
                    ? { members: targetGuest.members, subEventRsvps: targetGuest.subEventRsvps }
                    : {}),
                  ...updatedSource,
                  seatNumber: nextSourcePrimary,
                  plusOneSeatNumbers: nextSourcePlusOnes,
                },
                tableId,
                nextSourcePrimary,
                nextSourcePlusOnes
              );
              const refreshedPeer = syncGuestMemberSeatNumbers(
                {
                  ...(peerGuest
                    ? { members: peerGuest.members, subEventRsvps: peerGuest.subEventRsvps }
                    : {}),
                  ...updatedPeer,
                  seatNumber: nextPeerPrimary,
                  plusOneSeatNumbers: nextPeerPlusOnes,
                },
                tableId,
                nextPeerPrimary,
                nextPeerPlusOnes
              );

              return {
                ...refreshedSource,
                displacedGuests: [refreshedPeer],
                updatedGuests: [refreshedSource, refreshedPeer],
              };
            }

            // Destination chair is empty: move only this attendee to destSeat
            const nextSourceSeats = [...sourceSeats];
            nextSourceSeats[sourceSlotIdx] = destSeat;
            const nextPrimary = nextSourceSeats[0] || null;
            const nextPlusOnes = nextSourceSeats.slice(1).filter((s) => s >= 1);

            const updatedGuest = await client.invitationCode.update({
              where: { id: invitationCodeId },
              data: {
                tableId,
                seatNumber: nextPrimary,
                plusOneSeatNumbers: nextPlusOnes,
              },
            });

            await this.syncHouseholdMemberSeatsForBatch(
              client,
              [
                {
                  guestId: invitationCodeId,
                  tableId,
                  seatNumber: nextPrimary,
                  plusOneSeatNumbers: nextPlusOnes,
                },
              ],
              new Map([[invitationCodeId, targetGuest || updatedGuest]])
            );

            await createAuditSnapshot(
              'InvitationCode',
              invitationCodeId,
              {
                tableId,
                seatNumber: nextPrimary,
                plusOneSeatNumbers: nextPlusOnes,
                action: 'assignSeat',
              },
              author,
              client
            );

            return syncGuestMemberSeatNumbers(
              {
                ...(targetGuest
                  ? { members: targetGuest.members, subEventRsvps: targetGuest.subEventRsvps }
                  : {}),
                ...updatedGuest,
                seatNumber: nextPrimary,
                plusOneSeatNumbers: nextPlusOnes,
              },
              tableId,
              nextPrimary,
              nextPlusOnes
            );
          }
        } else if (isAttendeeScoped && incomingHeadcount > 1 && !existingAtTable) {
          throw new Error(
            'Validation Error: Individual attendee moves must stay on the same table. Move the entire household to change tables.'
          );
        }

        let effectiveOccupants = otherOccupants;
        const displacedBatchUpdates: PlannedSeatUpdate[] = [];
        const displacedGuestById = new Map<string, any>();
        const displacedPeerDtos: any[] = [];

        // If a valid seatNumber is specified, check primary seatNumber, plusOneSeatNumbers,
        // and HouseholdMember.seatNumber collisions and displace cleanly
        if (requestedSeatInRange !== null) {
          const resolvedOthers = resolveDetailedSeatAssignments(
            otherOccupants as unknown as InvitationCodeDTO[],
            table.capacity,
            tableId
          );
          const resolvedColliderId = resolvedOthers.get(requestedSeatInRange)?.guest.id;

          const collidingOccupants = otherOccupants.filter((occ) => {
            if (occ.seatNumber === requestedSeatInRange) return true;
            if (
              Array.isArray(occ.plusOneSeatNumbers) &&
              occ.plusOneSeatNumbers.includes(requestedSeatInRange)
            ) {
              return true;
            }
            if (
              Array.isArray((occ as any).members) &&
              (occ as any).members.some((m: any) => m?.seatNumber === requestedSeatInRange)
            ) {
              return true;
            }
            return resolvedColliderId === occ.id;
          });

          // Preserve fallback query for mocked clients where table.invitationCodes may be empty
          if (
            collidingOccupants.length === 0 &&
            typeof client?.invitationCode?.findFirst === 'function'
          ) {
            const fallbackOccupant = await client.invitationCode.findFirst({
              where: {
                tableId,
                seatNumber: requestedSeatInRange,
                NOT: { id: invitationCodeId },
              },
            });
            if (fallbackOccupant) {
              collidingOccupants.push(fallbackOccupant);
            }
          }

          const displacedById = new Map<string, TableOccupantRecord>();
          if (collidingOccupants.length === 1) {
            const occupant = collidingOccupants[0];
            const primaryCollides = occupant.seatNumber === requestedSeatInRange;
            const prevPlusOnes = Array.isArray(occupant.plusOneSeatNumbers)
              ? occupant.plusOneSeatNumbers
              : [];
            const nextPlusOnes = prevPlusOnes.filter((s) => s !== requestedSeatInRange);
            const plusOneChanged = nextPlusOnes.length !== prevPlusOnes.length;
            const nextPrimary = primaryCollides ? null : (occupant.seatNumber ?? null);

            const displacedUpdateData: Record<string, unknown> = {
              seatNumber: nextPrimary,
              ...(plusOneChanged ? { plusOneSeatNumbers: nextPlusOnes } : {}),
            };

            const updatedDisplaced = await client.invitationCode.update({
              where: { id: occupant.id },
              data: displacedUpdateData,
            });

            displacedBatchUpdates.push({
              guestId: occupant.id,
              tableId,
              seatNumber: nextPrimary,
              plusOneSeatNumbers: nextPlusOnes,
            });
            displacedGuestById.set(occupant.id, occupant);

            const refreshedDisplaced = syncGuestMemberSeatNumbers(
              {
                ...occupant,
                ...(updatedDisplaced || {}),
                tableId,
                seatNumber: nextPrimary,
                plusOneSeatNumbers: nextPlusOnes,
              },
              tableId,
              nextPrimary,
              nextPlusOnes
            );
            displacedById.set(occupant.id, refreshedDisplaced as TableOccupantRecord);
            displacedPeerDtos.push(refreshedDisplaced);
          } else if (collidingOccupants.length > 1) {
            for (const occupant of collidingOccupants) {
              const primaryCollides = occupant.seatNumber === requestedSeatInRange;
              const prevPlusOnes = Array.isArray(occupant.plusOneSeatNumbers)
                ? occupant.plusOneSeatNumbers
                : [];
              const nextPlusOnes = prevPlusOnes.filter((s) => s !== requestedSeatInRange);
              const nextPrimary = primaryCollides ? null : (occupant.seatNumber ?? null);

              displacedBatchUpdates.push({
                guestId: occupant.id,
                tableId,
                seatNumber: nextPrimary,
                plusOneSeatNumbers: nextPlusOnes,
              });
              displacedGuestById.set(occupant.id, occupant);

              const refreshedDisplaced = syncGuestMemberSeatNumbers(
                {
                  ...occupant,
                  tableId,
                  seatNumber: nextPrimary,
                  plusOneSeatNumbers: nextPlusOnes,
                },
                tableId,
                nextPrimary,
                nextPlusOnes
              );
              displacedById.set(occupant.id, refreshedDisplaced as TableOccupantRecord);
              displacedPeerDtos.push(refreshedDisplaced);
            }

            await this.bulkUpdateInvitationCodeSeats(client, displacedBatchUpdates);
          }

          if (displacedById.size > 0) {
            effectiveOccupants = otherOccupants.map((occ) => displacedById.get(occ.id) ?? occ);
          }
        }

        const hadPlusOneSeats =
          Array.isArray(targetGuest?.plusOneSeatNumbers) &&
          targetGuest.plusOneSeatNumbers.length > 0;

        let resolvedPrimarySeat: number | null = seatNumber ?? null;
        let resolvedPlusOneSeats: number[] | undefined;

        if (plusOneCount > 0) {
          const tracker = this.createSeatTracker(effectiveOccupants, table.capacity, tableId);
          const allocation = tracker.allocatePartySeats(
            incomingHeadcount,
            requestedSeatInRange
          );
          resolvedPrimarySeat = allocation.primarySeat;
          resolvedPlusOneSeats = allocation.plusOneSeats;
        } else {
          if (resolvedPrimarySeat !== null && resolvedPrimarySeat > table.capacity) {
            const tracker = this.createSeatTracker(effectiveOccupants, table.capacity, tableId);
            resolvedPrimarySeat = tracker.takePartySeats(1);
          }
          if (hadPlusOneSeats) {
            resolvedPlusOneSeats = [];
          }
        }

        const updateData: Record<string, unknown> = {
          tableId,
          seatNumber: resolvedPrimarySeat,
          ...(resolvedPlusOneSeats !== undefined
            ? { plusOneSeatNumbers: resolvedPlusOneSeats }
            : {}),
        };

        const updatedGuest = await client.invitationCode.update({
          where: { id: invitationCodeId },
          data: updateData,
        });

        const memberSyncGuestMap = new Map<string, any>([
          ...displacedGuestById.entries(),
          [invitationCodeId, targetGuest || updatedGuest],
        ]);
        await this.syncHouseholdMemberSeatsForBatch(
          client,
          [
            ...displacedBatchUpdates,
            {
              guestId: invitationCodeId,
              tableId,
              seatNumber: resolvedPrimarySeat,
              plusOneSeatNumbers: resolvedPlusOneSeats ?? [],
            },
          ],
          memberSyncGuestMap
        );

        await createAuditSnapshot(
          'InvitationCode',
          invitationCodeId,
          {
            tableId,
            seatNumber: resolvedPrimarySeat,
            ...(resolvedPlusOneSeats !== undefined
              ? { plusOneSeatNumbers: resolvedPlusOneSeats }
              : {}),
            action: 'assignSeat',
          },
          author,
          client
        );

        const refreshedGuest = syncGuestMemberSeatNumbers(
          {
            ...(targetGuest
              ? { members: targetGuest.members, subEventRsvps: targetGuest.subEventRsvps }
              : {}),
            ...updatedGuest,
            tableId,
            seatNumber: resolvedPrimarySeat,
            ...(resolvedPlusOneSeats !== undefined
              ? { plusOneSeatNumbers: resolvedPlusOneSeats }
              : {}),
          },
          tableId,
          resolvedPrimarySeat,
          resolvedPlusOneSeats ?? []
        );

        return displacedPeerDtos.length > 0
          ? {
            ...refreshedGuest,
            displacedGuests: displacedPeerDtos,
            updatedGuests: [refreshedGuest, ...displacedPeerDtos],
          }
          : refreshedGuest;
      }

      const targetGuest = await this.loadOptionalGuestById(client, invitationCodeId);
      const requestedUnassignMemberId =
        typeof options?.memberId === 'string' ? options.memberId.trim() : '';

      if (
        requestedUnassignMemberId &&
        (!targetGuest || !Array.isArray(targetGuest.members) || targetGuest.members.length === 0)
      ) {
        throw new Error(
          'Validation Error: Requested attendee does not belong to the attending household roster.'
        );
      }

      // Attendee-scoped single-member unassign: clear only that member's tableId & seatNumber
      if (
        isAttendeeScoped &&
        targetGuest &&
        Array.isArray(targetGuest.members) &&
        targetGuest.members.length > 0
      ) {
        const attendingMembers = getAttendingHouseholdMembersForSeating(targetGuest);
        const targetMember = this.resolveAttendingTargetMember(attendingMembers, options);

        const hasExplicit = attendingMembers.some(
          (m) => typeof m.tableId === 'string' && m.tableId.length > 0
        );
        const legacyPlusOnes: number[] = Array.isArray(targetGuest.plusOneSeatNumbers)
          ? targetGuest.plusOneSeatNumbers
          : [];
        const attIndexById = new Map<string, number>();
        attendingMembers.forEach((m, idx) => {
          if (m.id) attIndexById.set(m.id, idx);
        });
        const nextMembers = targetGuest.members.map((m: any) => {
          if (m.id === targetMember.id) {
            return { ...m, tableId: null, seatNumber: null };
          }
          if (hasExplicit) {
            return { ...m, tableId: m.tableId ?? null };
          }
          const attIdx = m.id ? attIndexById.get(m.id) : undefined;
          if (attIdx === undefined) {
            return { ...m, tableId: null, seatNumber: null };
          }
          const legacySeat =
            attIdx === 0
              ? (typeof targetGuest.seatNumber === 'number' ? targetGuest.seatNumber : null)
              : (typeof legacyPlusOnes[attIdx - 1] === 'number'
                ? legacyPlusOnes[attIdx - 1]
                : null);
          return {
            ...m,
            tableId: targetGuest.tableId ?? null,
            seatNumber: typeof m.seatNumber === 'number' ? m.seatNumber : legacySeat,
          };
        });

        const synced = this.computeSyncedInvitationLegacyFields(targetGuest, nextMembers);
        const hadPlusOneSeats =
          Array.isArray(targetGuest.plusOneSeatNumbers) &&
          targetGuest.plusOneSeatNumbers.length > 0;

        const updatedGuest = await client.invitationCode.update({
          where: { id: invitationCodeId },
          data:
            synced.tableId !== null || hadPlusOneSeats
              ? {
                tableId: synced.tableId,
                seatNumber: synced.seatNumber,
                plusOneSeatNumbers: synced.plusOneSeatNumbers,
              }
              : { tableId: null, seatNumber: null },
        });

        const memberUpdates: Array<{ id: string; tableId: string | null; seatNumber: number | null }> =
          !hasExplicit
            ? nextMembers
              .filter((m: any) => Boolean(m?.id))
              .map((m: any) => ({
                id: m.id,
                tableId: m.tableId ?? null,
                seatNumber: typeof m.seatNumber === 'number' ? m.seatNumber : null,
              }))
            : [{ id: targetMember.id, tableId: null, seatNumber: null }];

        await this.persistMemberTableSeats(client, memberUpdates);

        await createAuditSnapshot(
          'InvitationCode',
          invitationCodeId,
          {
            tableId: synced.tableId,
            seatNumber: synced.seatNumber,
            plusOneSeatNumbers: synced.plusOneSeatNumbers,
            memberId: targetMember.id,
            action: 'assignSeat',
          },
          author,
          client
        );

        return {
          ...targetGuest,
          ...updatedGuest,
          tableId: synced.tableId,
          seatNumber: synced.seatNumber,
          plusOneSeatNumbers: synced.plusOneSeatNumbers,
          members: nextMembers,
        };
      }

      const hadPlusOneSeats =
        Array.isArray(targetGuest?.plusOneSeatNumbers) &&
        targetGuest.plusOneSeatNumbers.length > 0;

      const updatedGuest = await client.invitationCode.update({
        where: { id: invitationCodeId },
        data: hadPlusOneSeats
          ? { tableId: null, seatNumber: null, plusOneSeatNumbers: [] }
          : { tableId: null, seatNumber: null },
      });

      if (typeof client?.householdMember?.updateMany === 'function') {
        await client.householdMember.updateMany({
          where: { invitationCodeId },
          data: { tableId: null, seatNumber: null },
        });
      }

      await createAuditSnapshot(
        'InvitationCode',
        invitationCodeId,
        { tableId: null, seatNumber: null, action: 'assignSeat' },
        author,
        client
      );

      return syncGuestMemberSeatNumbers(
        {
          ...(targetGuest
            ? { members: targetGuest.members, subEventRsvps: targetGuest.subEventRsvps }
            : {}),
          ...updatedGuest,
          tableId: null,
          seatNumber: null,
          ...(hadPlusOneSeats ? { plusOneSeatNumbers: [] } : {}),
        },
        null,
        null,
        []
      );
    });
  }

  async assignSeatsBatch(
    invitationCodeIds: string[],
    tableId: string | null,
    options?: {
      action?: 'assignBatch' | 'clearTable' | 'undo';
      author?: string;
      sourceTableId?: string;
    }
  ) {
    const uniqueIds = Array.from(
      new Set((invitationCodeIds || []).map((id) => id?.trim()).filter(Boolean))
    );
    if (uniqueIds.length === 0) {
      throw new Error('Validation Error: At least one invitation code ID is required.');
    }

    const author = options?.author?.trim() || 'Admin';
    const actionLabel = options?.action || (tableId ? 'assignBatch' : 'clearTable');
    const sourceTableId = options?.sourceTableId?.trim() || undefined;

    return this.repo.transaction(async (txRepo) => {
      const client = txRepo.client;

      const { targetGuests, guestById } = await this.loadGuestsByIds(client, uniqueIds);
      const targetIdSet = new Set<string>(uniqueIds);
      const plannedUpdates: PlannedSeatUpdate[] = [];

      if (tableId) {
        for (const guest of targetGuests) {
          if (!isGuestEligibleForSeating(guest)) {
            throw new Error(
              'Validation Error: Declined RSVPs and address-collection entries cannot be assigned to tables.'
            );
          }
        }

        const incomingHeadcount = getGuestsHeadcount(targetGuests);
        const table = await this.findTableWithOccupants(client, tableId);
        const existingOtherOccupants = this.filterOtherOccupantsAndAssertCapacity(
          table,
          targetIdSet,
          incomingHeadcount
        );
        const { allocatePartySeats } = this.createSeatTracker(
          existingOtherOccupants,
          table.capacity,
          tableId
        );

        for (const guestId of uniqueIds) {
          const existing = guestById.get(guestId);
          const partySize = existing ? getGuestPartySize(existing) : 1;
          const preferredSeat =
            existing?.tableId === tableId &&
            typeof existing.seatNumber === 'number' &&
            existing.seatNumber >= 1 &&
            existing.seatNumber <= table.capacity
              ? existing.seatNumber
              : null;

          const existingPlusOneSeats =
            existing?.tableId === tableId && Array.isArray(existing.plusOneSeatNumbers)
              ? existing.plusOneSeatNumbers
              : undefined;

          const allocation = allocatePartySeats(
            partySize,
            preferredSeat,
            existingPlusOneSeats
          );

          plannedUpdates.push({
            guestId,
            tableId,
            seatNumber: allocation.primarySeat,
            plusOneSeatNumbers: allocation.plusOneSeats,
          });
        }
      } else if (sourceTableId) {
        const hasAnyRelationalMembers = targetGuests.some(
          (g: any) => Array.isArray(g?.members) && g.members.length > 0
        );
        if (hasAnyRelationalMembers) {
          const explicitMemberGuestIds: string[] = [];
          const legacyMemberGuestIds: string[] = [];
          const updatedGuests: any[] = [];
          const auditRecords: Array<{
            entityId: string;
            data: {
              tableId: string | null;
              seatNumber: number | null;
              plusOneSeatNumbers?: number[];
              action: BatchSeatAuditAction;
            };
          }> = [];

          for (const guestId of uniqueIds) {
            const guest = guestById.get(guestId);
            if (!guest) continue;
            const roster: any[] = Array.isArray(guest.members) ? guest.members : [];
            if (roster.length > 0) {
              const hasExplicitMemberTableIds = roster.some(
                (m: any) => typeof m?.tableId === 'string' && m.tableId.length > 0
              );
              if (hasExplicitMemberTableIds) {
                explicitMemberGuestIds.push(guestId);
              } else if (guest.tableId === sourceTableId) {
                legacyMemberGuestIds.push(guestId);
              }
              const nextMembers = roster.map((m: any) => {
                const effectiveTid = hasExplicitMemberTableIds
                  ? (typeof m?.tableId === 'string' && m.tableId.length > 0 ? m.tableId : null)
                  : (guest.tableId ?? null);
                if (effectiveTid === sourceTableId) {
                  return { ...m, tableId: null, seatNumber: null };
                }
                return m;
              });
              const synced = this.computeSyncedInvitationLegacyFields(guest, nextMembers);
              plannedUpdates.push({
                guestId,
                tableId: synced.tableId,
                seatNumber: synced.seatNumber,
                plusOneSeatNumbers: synced.plusOneSeatNumbers,
              });
              auditRecords.push({
                entityId: guestId,
                data: {
                  tableId: synced.tableId,
                  seatNumber: synced.seatNumber,
                  ...(synced.plusOneSeatNumbers.length > 0
                    ? { plusOneSeatNumbers: synced.plusOneSeatNumbers }
                    : {}),
                  action: actionLabel,
                },
              });
              updatedGuests.push({
                ...guest,
                tableId: synced.tableId,
                seatNumber: synced.seatNumber,
                plusOneSeatNumbers: synced.plusOneSeatNumbers,
                members: nextMembers,
              });
            } else if (guest.tableId === sourceTableId) {
              plannedUpdates.push({
                guestId,
                tableId: null,
                seatNumber: null,
                plusOneSeatNumbers: [],
              });
              auditRecords.push({
                entityId: guestId,
                data: {
                  tableId: null,
                  seatNumber: null,
                  action: actionLabel,
                },
              });
              updatedGuests.push({
                ...guest,
                tableId: null,
                seatNumber: null,
                plusOneSeatNumbers: [],
              });
            }
          }

          if (typeof client?.householdMember?.updateMany === 'function') {
            if (explicitMemberGuestIds.length > 0) {
              await client.householdMember.updateMany({
                where: {
                  invitationCodeId: { in: explicitMemberGuestIds },
                  tableId: sourceTableId,
                },
                data: { tableId: null, seatNumber: null },
              });
            }
            if (legacyMemberGuestIds.length > 0) {
              await client.householdMember.updateMany({
                where: {
                  invitationCodeId: { in: legacyMemberGuestIds },
                },
                data: { tableId: null, seatNumber: null },
              });
            }
          }

          if (plannedUpdates.length > 0) {
            await this.bulkUpdateInvitationCodeSeats(client, plannedUpdates);
            await createBatchAuditSnapshots('InvitationCode', auditRecords, author, client);
          }

          return {
            updatedGuests,
          };
        }

        for (const guestId of uniqueIds) {
          const guest = guestById.get(guestId);
          if (guest && guest.tableId !== sourceTableId) continue;
          plannedUpdates.push({
            guestId,
            tableId: null,
            seatNumber: null,
            plusOneSeatNumbers: [],
          });
        }
      } else {
        for (const guestId of uniqueIds) {
          plannedUpdates.push({
            guestId,
            tableId: null,
            seatNumber: null,
            plusOneSeatNumbers: [],
          });
        }
      }

      const updatedGuests = await this.applyBatchSeatUpdates(
        client,
        plannedUpdates,
        guestById,
        actionLabel,
        author
      );

      return {
        updatedGuests,
      };
    });
  }

  async restoreSeatAssignments(
    assignments: Array<{
      invitationCodeId: string;
      tableId: string | null;
      seatNumber?: number | null;
      plusOneSeatNumbers?: number[];
      memberAssignments?: MemberSeatAssignmentInput[];
    }>,
    options?: {
      action?: 'assignBatch' | 'clearTable' | 'undo';
      author?: string;
    }
  ) {
    if (!assignments || assignments.length === 0) {
      throw new Error('Validation Error: At least one assignment is required.');
    }

    const dedupedMap = new Map<
      string,
      {
        invitationCodeId: string;
        tableId: string | null;
        seatNumber: number | null;
        plusOneSeatNumbers: number[];
        memberAssignments?: MemberSeatAssignmentInput[];
      }
    >();
    for (const entry of assignments) {
      const id = entry.invitationCodeId?.trim();
      if (!id) continue;
      const normalizedTableId = entry.tableId || null;
      dedupedMap.set(id, {
        invitationCodeId: id,
        tableId: normalizedTableId,
        seatNumber: normalizedTableId ? (entry.seatNumber ?? null) : null,
        plusOneSeatNumbers:
          normalizedTableId && Array.isArray(entry.plusOneSeatNumbers)
            ? entry.plusOneSeatNumbers
            : [],
        ...(Array.isArray(entry.memberAssignments) && entry.memberAssignments.length > 0
          ? { memberAssignments: entry.memberAssignments }
          : {}),
      });
    }

    const normalizedEntries = Array.from(dedupedMap.values());
    if (normalizedEntries.length === 0) {
      throw new Error('Validation Error: At least one assignment is required.');
    }

    const author = options?.author?.trim() || 'Admin';
    const actionLabel = options?.action || 'undo';
    const uniqueIds = normalizedEntries.map((e) => e.invitationCodeId);
    const batchIdSet = new Set(uniqueIds);

    return this.repo.transaction(async (txRepo) => {
      const client = txRepo.client;

      const { guestById } = await this.loadGuestsByIds(client, uniqueIds);

      const legacyEntries: typeof normalizedEntries = [];
      const memberEntries: typeof normalizedEntries = [];
      for (const entry of normalizedEntries) {
        if (Array.isArray(entry.memberAssignments) && entry.memberAssignments.length > 0) {
          memberEntries.push(entry);
        } else {
          legacyEntries.push(entry);
        }
      }

      // 1. Validate per-member restore entries against each invitation's roster before any writes
      const explicitMemberRows: Array<{
        id: string;
        tableId: string | null;
        seatNumber: number | null;
      }> = [];
      const plannedMembersByGuestId = new Map<string, any[]>();
      const plannedMembersByTableId = new Map<
        string,
        Array<{ guestId: string; memberId: string; seatNumber: number | null }>
      >();
      const targetTableIdSet = new Set<string>();

      for (const entry of legacyEntries) {
        if (entry.tableId) {
          targetTableIdSet.add(entry.tableId);
        }
      }

      for (const entry of memberEntries) {
        const guest = guestById.get(entry.invitationCodeId);
        const roster = Array.isArray(guest?.members) ? guest.members : [];
        const rosterIdSet = new Set(roster.map((m: any) => m.id).filter(Boolean));
        const seenMemberIds = new Set<string>();
        const overrideMap = new Map<
          string,
          { tableId: string | null; seatNumber: number | null }
        >();

        for (const ma of entry.memberAssignments!) {
          const memberId = typeof ma.memberId === 'string' ? ma.memberId.trim() : '';
          if (!memberId || !rosterIdSet.has(memberId)) {
            throw new Error(
              'Validation Error: Member assignment does not belong to the specified invitation.'
            );
          }
          if (seenMemberIds.has(memberId)) {
            throw new Error(
              'Validation Error: Duplicate member assignment in restore payload.'
            );
          }
          seenMemberIds.add(memberId);

          const normalizedTid = ma.tableId?.trim() || null;
          const normalizedSeat = normalizedTid ? (ma.seatNumber ?? null) : null;
          if (
            normalizedSeat !== null &&
            (!Number.isInteger(normalizedSeat) || normalizedSeat < 1)
          ) {
            throw new Error(
              'Validation Error: Seat number must be a positive integer.'
            );
          }
          overrideMap.set(memberId, { tableId: normalizedTid, seatNumber: normalizedSeat });
          explicitMemberRows.push({
            id: memberId,
            tableId: normalizedTid,
            seatNumber: normalizedSeat,
          });
        }

        const nextMembers = roster.map((m: any) => {
          const ov = m.id ? overrideMap.get(m.id) : undefined;
          return ov ? { ...m, tableId: ov.tableId, seatNumber: ov.seatNumber } : m;
        });
        plannedMembersByGuestId.set(entry.invitationCodeId, nextMembers);

        for (const m of nextMembers) {
          const tid = typeof m.tableId === 'string' && m.tableId.length > 0 ? m.tableId : null;
          if (!tid) continue;
          targetTableIdSet.add(tid);
          const list = plannedMembersByTableId.get(tid) ?? [];
          list.push({
            guestId: entry.invitationCodeId,
            memberId: m.id,
            seatNumber: typeof m.seatNumber === 'number' ? m.seatNumber : null,
          });
          plannedMembersByTableId.set(tid, list);
        }
      }

      const targetTableIds = Array.from(targetTableIdSet);
      const displacedLegacyUpdatesById = new Map<string, PlannedSeatUpdate>();
      const displacedMemberRowsById = new Map<
        string,
        { id: string; tableId: string | null; seatNumber: number | null }
      >();
      const displacedMemberGuestMap = new Map<string, { guest: any; members: any[] }>();
      const clampedEntryMap = new Map<string, PartySeatAllocation>();

      if (targetTableIds.length > 0) {
        const relInclude = this.getGuestRelationalInclude(client);
        const rawTables = await client.seatingTable.findMany({
          where: { id: { in: targetTableIds } },
          include: {
            invitationCodes: relInclude ? { include: relInclude } : true,
            ...(relInclude
              ? {
                householdMembers: {
                  orderBy: { seatNumber: 'asc' as const },
                  select: { invitationCodeId: true },
                },
              }
              : {}),
          },
        });

        const tables = await SeatingTableAdminService.hydrateTableOccupants(
          client,
          rawTables || []
        );
        const tableMap = new Map<string, any>(tables.map((t: any) => [t.id, t]));

        for (const tid of targetTableIds) {
          const table = tableMap.get(tid);
          const incomingLegacyForTable = legacyEntries.filter((e) => e.tableId === tid);
          const incomingMembersForTable = plannedMembersByTableId.get(tid) ?? [];
          const legacyHeadcount = incomingLegacyForTable.reduce((sum, entry) => {
            const guest = guestById.get(entry.invitationCodeId);
            return sum + (guest ? getGuestPartySize(guest) : 1);
          }, 0);
          const totalIncomingHeadcount = legacyHeadcount + incomingMembersForTable.length;

          const otherOccupants = this.filterOtherOccupantsAndAssertCapacity(
            table,
            batchIdSet,
            totalIncomingHeadcount
          );

          // 2. Validate final per-member seating plan against destination table capacity
          //    and displace any colliding non-batch occupants to seatNumber: null
          const claimedMemberSeats = new Set<number>();
          let effectiveOtherOccupants: TableOccupantRecord[] = otherOccupants;
          if (incomingMembersForTable.length > 0) {
            for (const memberPlan of incomingMembersForTable) {
              if (memberPlan.seatNumber !== null) {
                if (memberPlan.seatNumber > table.capacity) {
                  throw new Error(
                    `Validation Error: Seat ${memberPlan.seatNumber} exceeds capacity ${table.capacity} for table "${table.name}".`
                  );
                }
                if (claimedMemberSeats.has(memberPlan.seatNumber)) {
                  throw new Error(
                    `Validation Error: Seat ${memberPlan.seatNumber} at table "${table.name}" is assigned to multiple attendees.`
                  );
                }
                claimedMemberSeats.add(memberPlan.seatNumber);
              }
            }

            if (claimedMemberSeats.size > 0) {
              effectiveOtherOccupants = otherOccupants.map((occ) => {
                const existingMemberDisplacement = displacedMemberGuestMap.get(occ.id);
                const occMembers: any[] = existingMemberDisplacement
                  ? existingMemberDisplacement.members
                  : Array.isArray((occ as any).members)
                    ? (occ as any).members
                    : [];
                const hasExplicitMemberTables =
                  occMembers.length > 0 &&
                  occMembers.some(
                    (m: any) => typeof m?.tableId === 'string' && m.tableId.length > 0
                  );

                if (hasExplicitMemberTables) {
                  let anyMemberCollides = false;
                  const nextMembers = occMembers.map((m: any) => {
                    if (
                      m?.tableId === tid &&
                      typeof m?.seatNumber === 'number' &&
                      claimedMemberSeats.has(m.seatNumber)
                    ) {
                      anyMemberCollides = true;
                      if (typeof m.id === 'string' && m.id.length > 0) {
                        displacedMemberRowsById.set(m.id, {
                          id: m.id,
                          tableId: tid,
                          seatNumber: null,
                        });
                      }
                      return { ...m, seatNumber: null };
                    }
                    return m;
                  });

                  if (anyMemberCollides) {
                    displacedMemberGuestMap.set(occ.id, { guest: occ, members: nextMembers });
                    guestById.set(occ.id, occ);
                    const synced = this.computeSyncedInvitationLegacyFields(occ, nextMembers);
                    return {
                      ...occ,
                      tableId: synced.tableId,
                      seatNumber: synced.seatNumber,
                      plusOneSeatNumbers: synced.plusOneSeatNumbers,
                      members: nextMembers,
                    } as TableOccupantRecord;
                  }
                  return occ;
                }

                const primaryCollides =
                  typeof occ.seatNumber === 'number' && claimedMemberSeats.has(occ.seatNumber);
                const plusOnes = Array.isArray(occ.plusOneSeatNumbers)
                  ? occ.plusOneSeatNumbers
                  : [];
                const plusOneCollides = plusOnes.some(
                  (ps) => typeof ps === 'number' && claimedMemberSeats.has(ps)
                );
                const memberSeatCollides = occMembers.some(
                  (m: any) => typeof m?.seatNumber === 'number' && claimedMemberSeats.has(m.seatNumber)
                );

                if (primaryCollides || plusOneCollides || memberSeatCollides) {
                  const nextPrimary = primaryCollides ? null : (occ.seatNumber ?? null);
                  const nextPlusOnes = plusOneCollides
                    ? plusOnes.filter((ps) => !claimedMemberSeats.has(ps))
                    : plusOnes;
                  displacedLegacyUpdatesById.set(occ.id, {
                    guestId: occ.id,
                    tableId: tid,
                    seatNumber: nextPrimary,
                    plusOneSeatNumbers: nextPlusOnes,
                  });
                  guestById.set(occ.id, occ);
                  return syncGuestMemberSeatNumbers(
                    { ...occ, seatNumber: nextPrimary, plusOneSeatNumbers: nextPlusOnes },
                    tid,
                    nextPrimary,
                    nextPlusOnes
                  ) as TableOccupantRecord;
                }
                return occ;
              });
            }
          }

          if (incomingLegacyForTable.length > 0) {
            const incomingSeats = new Set<number>();
            for (const e of incomingLegacyForTable) {
              const guest = guestById.get(e.invitationCodeId);
              const partySize = guest ? getGuestPartySize(guest) : 1;
              if (
                typeof e.seatNumber === 'number' &&
                e.seatNumber >= 1 &&
                e.seatNumber <= table.capacity
              ) {
                incomingSeats.add(e.seatNumber);
                if (e.plusOneSeatNumbers.length > 0) {
                  for (const ps of e.plusOneSeatNumbers) {
                    if (typeof ps === 'number' && ps >= 1 && ps <= table.capacity) {
                      incomingSeats.add(ps);
                    }
                  }
                } else {
                  for (let offset = 1; offset < partySize; offset++) {
                    if (e.seatNumber + offset <= table.capacity) {
                      incomingSeats.add(e.seatNumber + offset);
                    }
                  }
                }
              } else {
                for (const ps of e.plusOneSeatNumbers) {
                  if (typeof ps === 'number' && ps >= 1 && ps <= table.capacity) {
                    incomingSeats.add(ps);
                  }
                }
              }
            }

            const remainingOccupants: TableOccupantRecord[] = [];
            for (const occ of effectiveOtherOccupants) {
              const existingMemberDisplacement = displacedMemberGuestMap.get(occ.id);
              if (existingMemberDisplacement) {
                let anyMemberCollides = false;
                const nextMembers = existingMemberDisplacement.members.map((m: any) => {
                  if (
                    m?.tableId === tid &&
                    typeof m?.seatNumber === 'number' &&
                    incomingSeats.has(m.seatNumber)
                  ) {
                    anyMemberCollides = true;
                    if (typeof m.id === 'string' && m.id.length > 0) {
                      displacedMemberRowsById.set(m.id, {
                        id: m.id,
                        tableId: tid,
                        seatNumber: null,
                      });
                    }
                    return { ...m, seatNumber: null };
                  }
                  return m;
                });
                if (anyMemberCollides) {
                  displacedMemberGuestMap.set(occ.id, {
                    guest: existingMemberDisplacement.guest,
                    members: nextMembers,
                  });
                  const synced = this.computeSyncedInvitationLegacyFields(
                    existingMemberDisplacement.guest,
                    nextMembers
                  );
                  remainingOccupants.push({
                    ...occ,
                    tableId: synced.tableId,
                    seatNumber: synced.seatNumber,
                    plusOneSeatNumbers: synced.plusOneSeatNumbers,
                    members: nextMembers,
                  } as TableOccupantRecord);
                } else {
                  remainingOccupants.push(occ);
                }
                continue;
              }

              const primaryCollides =
                typeof occ.seatNumber === 'number' && incomingSeats.has(occ.seatNumber);
              const plusOnes = Array.isArray(occ.plusOneSeatNumbers)
                ? occ.plusOneSeatNumbers
                : [];
              const plusOneCollides = plusOnes.some(
                (ps) => typeof ps === 'number' && incomingSeats.has(ps)
              );
              const memberSeatCollides =
                Array.isArray((occ as any).members) &&
                (occ as any).members.some(
                  (m: any) => typeof m?.seatNumber === 'number' && incomingSeats.has(m.seatNumber)
                );
              if (primaryCollides || plusOneCollides || memberSeatCollides) {
                const nextPrimary = primaryCollides ? null : (occ.seatNumber ?? null);
                const nextPlusOnes = plusOneCollides
                  ? plusOnes.filter((ps) => !incomingSeats.has(ps))
                  : plusOnes;
                displacedLegacyUpdatesById.set(occ.id, {
                  guestId: occ.id,
                  tableId: tid,
                  seatNumber: nextPrimary,
                  plusOneSeatNumbers: nextPlusOnes,
                });
                guestById.set(occ.id, occ);
                remainingOccupants.push(
                  syncGuestMemberSeatNumbers(
                    { ...occ, seatNumber: nextPrimary, plusOneSeatNumbers: nextPlusOnes },
                    tid,
                    nextPrimary,
                    nextPlusOnes
                  ) as TableOccupantRecord
                );
              } else {
                remainingOccupants.push(occ);
              }
            }

            const tracker = this.createSeatTracker(remainingOccupants, table.capacity, tid);
            for (const reservedSeat of claimedMemberSeats) {
              tracker.usedSeats.add(reservedSeat);
            }
            for (const e of incomingLegacyForTable) {
              const guest = guestById.get(e.invitationCodeId);
              const partySize = guest ? getGuestPartySize(guest) : 1;
              if (
                typeof e.seatNumber === 'number' &&
                e.seatNumber >= 1 &&
                e.seatNumber <= table.capacity
              ) {
                const reserved = tracker.allocatePartySeats(
                  partySize,
                  e.seatNumber,
                  e.plusOneSeatNumbers
                );
                clampedEntryMap.set(e.invitationCodeId, reserved);
              } else if (typeof e.seatNumber === 'number' && e.seatNumber > table.capacity) {
                const reserved = tracker.allocatePartySeats(partySize);
                clampedEntryMap.set(e.invitationCodeId, reserved);
              } else {
                clampedEntryMap.set(e.invitationCodeId, {
                  primarySeat: e.seatNumber,
                  plusOneSeats: e.plusOneSeatNumbers,
                });
              }
            }
          }
        }
      }

      const allUpdates: PlannedSeatUpdate[] = [
        ...Array.from(displacedLegacyUpdatesById.values()),
        ...legacyEntries.map((e) => ({
          guestId: e.invitationCodeId,
          tableId: e.tableId,
          seatNumber: clampedEntryMap.has(e.invitationCodeId)
            ? clampedEntryMap.get(e.invitationCodeId)!.primarySeat
            : e.seatNumber,
          plusOneSeatNumbers: clampedEntryMap.has(e.invitationCodeId)
            ? clampedEntryMap.get(e.invitationCodeId)!.plusOneSeats
            : e.plusOneSeatNumbers,
        })),
      ];

      const updatedGuests: any[] =
        allUpdates.length > 0
          ? await this.applyBatchSeatUpdates(client, allUpdates, guestById, actionLabel, author)
          : [];

      // 3. Persist validated per-member tableId/seatNumber restorations, displaced relational
      //    occupants, and sync legacy invitation fields
      if (memberEntries.length > 0 || displacedMemberGuestMap.size > 0) {
        const allMemberRowsToPersist = [
          ...explicitMemberRows,
          ...Array.from(displacedMemberRowsById.values()),
        ];
        await this.persistMemberTableSeats(client, allMemberRowsToPersist);
        const memberLegacyUpdates: PlannedSeatUpdate[] = [];
        const memberAuditRecords: Array<{
          entityId: string;
          data: {
            tableId: string | null;
            seatNumber: number | null;
            plusOneSeatNumbers: number[];
            action: BatchSeatAuditAction;
          };
        }> = [];
        const restoredMemberGuests: any[] = [];

        for (const entry of memberEntries) {
          const g = guestById.get(entry.invitationCodeId);
          const nextMembers = plannedMembersByGuestId.get(entry.invitationCodeId) ?? [];
          const synced = this.computeSyncedInvitationLegacyFields(g, nextMembers);
          memberLegacyUpdates.push({
            guestId: g.id,
            tableId: synced.tableId,
            seatNumber: synced.seatNumber,
            plusOneSeatNumbers: synced.plusOneSeatNumbers,
          });
          memberAuditRecords.push({
            entityId: g.id,
            data: {
              tableId: synced.tableId,
              seatNumber: synced.seatNumber,
              plusOneSeatNumbers: synced.plusOneSeatNumbers,
              action: actionLabel,
            },
          });
          restoredMemberGuests.push({
            ...g,
            tableId: synced.tableId,
            seatNumber: synced.seatNumber,
            plusOneSeatNumbers: synced.plusOneSeatNumbers,
            members: nextMembers,
          });
        }

        for (const { guest: displacedGuest, members: nextMembers } of displacedMemberGuestMap.values()) {
          const synced = this.computeSyncedInvitationLegacyFields(displacedGuest, nextMembers);
          memberLegacyUpdates.push({
            guestId: displacedGuest.id,
            tableId: synced.tableId,
            seatNumber: synced.seatNumber,
            plusOneSeatNumbers: synced.plusOneSeatNumbers,
          });
          memberAuditRecords.push({
            entityId: displacedGuest.id,
            data: {
              tableId: synced.tableId,
              seatNumber: synced.seatNumber,
              plusOneSeatNumbers: synced.plusOneSeatNumbers,
              action: actionLabel,
            },
          });
          restoredMemberGuests.push({
            ...displacedGuest,
            tableId: synced.tableId,
            seatNumber: synced.seatNumber,
            plusOneSeatNumbers: synced.plusOneSeatNumbers,
            members: nextMembers,
          });
        }

        await this.bulkUpdateInvitationCodeSeats(client, memberLegacyUpdates);
        await createBatchAuditSnapshots('InvitationCode', memberAuditRecords, author, client);
        updatedGuests.push(...restoredMemberGuests);
      }

      return {
        updatedGuests,
      };
    });
  }

  async autoAssignSeats(
    author: string = 'Admin',
    options?: AutoAssignOptions
  ): Promise<AutoAssignResultDTO> {
    const includePending = options?.includePending ?? true;
    const keepHouseholdsIntact = options?.keepHouseholdsIntact ?? false;
    const filterGroup = options?.partyGroup?.trim().toLowerCase() || null;
    const filterTags =
      options?.partyTags && options.partyTags.length > 0
        ? new Set(options.partyTags.map((t) => t.trim().toLowerCase()).filter(Boolean))
        : null;

    return this.repo.transaction(async (txRepo) => {
      const client = txRepo.client;

      const relInclude = this.getGuestRelationalInclude(client);

      // 1. Query all tables with their current occupants (including split householdMembers via lazy hydration)
      const rawTables = await client.seatingTable.findMany({
        include: {
          invitationCodes: {
            orderBy: { seatNumber: 'asc' },
            ...(relInclude ? { include: relInclude } : {}),
          },
          ...(relInclude
            ? {
              householdMembers: {
                orderBy: { seatNumber: 'asc' as const },
                select: { invitationCodeId: true },
              },
            }
            : {}),
        },
        orderBy: { name: 'asc' },
      });
      const tables = await SeatingTableAdminService.hydrateTableOccupants(client, rawTables || []);

      // 2. Query all unassigned invitation codes (including partially seated households with unseated members)
      const rawUnassignedGuests = await client.invitationCode.findMany({
        where: relInclude
          ? {
            OR: [
              { tableId: null },
              { members: { some: { tableId: null } } },
            ],
          }
          : { tableId: null },
        orderBy: [{ householdName: 'asc' }, { guestName: 'asc' }],
        ...(relInclude ? { include: relInclude } : {}),
      });

      interface CachedGuestPartyMetadata {
        partySize: number;
        partyGroup: string | null;
        partyGroups: string[];
        partyTags: string[];
        isPartiallySeated: boolean;
        unseatedMemberIds: string[];
      }

      const metadataByGuest = new Map<any, CachedGuestPartyMetadata>();
      const partySizeById = new Map<string, number>();
      const unassignedGuests: any[] = [];
      let totalPoolHeadcount = 0;

      for (const guest of rawUnassignedGuests || []) {
        if (!isGuestEligibleForSeating(guest)) {
          continue;
        }
        if (!includePending && getGuestAttendanceStatus(guest) !== 'attending') {
          continue;
        }
        const partyGroup = extractNormalizedPartyGroup(guest);
        if (filterGroup && partyGroup !== filterGroup) {
          continue;
        }
        const partyTags = extractNormalizedPartyTags(guest);
        if (filterTags && !partyTags.some((t) => filterTags.has(t))) {
          continue;
        }

        const progress = getHouseholdSeatingProgress(guest);
        if (progress.totalCount > 0 && progress.isFullySeated) {
          continue;
        }
        const unseatedMemberIds = progress.isPartiallySeated
          ? progress.members
            .filter((m) => !m.tableId && Boolean(m.memberId))
            .map((m) => m.memberId as string)
          : [];
        const isPartiallySeated = progress.isPartiallySeated && unseatedMemberIds.length > 0;
        const partySize = isPartiallySeated ? unseatedMemberIds.length : getGuestPartySize(guest);

        unassignedGuests.push(guest);
        metadataByGuest.set(guest, {
          partySize,
          partyGroup,
          partyGroups: partyGroup ? [partyGroup] : [],
          partyTags,
          isPartiallySeated,
          unseatedMemberIds,
        });
        if (guest.id) {
          partySizeById.set(guest.id, partySize);
        }
        totalPoolHeadcount += partySize;
      }

      if (unassignedGuests.length === 0) {
        return {
          assignedCount: 0,
          unassignedCount: 0,
          assignedGuests: [],
        };
      }

      // Initialize seating table tracking state (skipping zero-capacity landmarks)
      interface TableState {
        id: string;
        name: string;
        capacity: number;
        remainingCapacity: number;
        allocatePartySeats: (partySize: number) => PartySeatAllocation;
        groups: Set<string>;
        tags: Set<string>;
      }

      const tableStates: TableState[] = (tables || [])
        .filter((t: any) => !t.isSample && !isLandmarkTable(t) && Number(t.capacity) > 0)
        .map((t: any) => {
          const occupants: any[] = (t.invitationCodes || []).filter((g: any) =>
            isGuestEligibleForSeating(g)
          );
          const capacity = Number(t.capacity) || 0;
          const { allocatePartySeats } = this.createSeatTracker(occupants, capacity, t.id);
          const occupiedHeadcount = getGuestsHeadcount(occupants, t.id);
          const remainingCapacity = Math.max(0, capacity - occupiedHeadcount);

          const groups = new Set<string>();
          const tags = new Set<string>();
          for (const occ of occupants) {
            const pg = extractNormalizedPartyGroup(occ);
            if (pg) groups.add(pg);
            for (const tag of extractNormalizedPartyTags(occ)) {
              tags.add(tag);
            }
          }

          return {
            id: t.id,
            name: t.name,
            capacity,
            remainingCapacity,
            allocatePartySeats,
            groups,
            tags,
          };
        });

      tableStates.sort((a, b) => a.name.localeCompare(b.name));

      interface HouseholdUnit {
        key: string;
        isNamedHousehold: boolean;
        guests: any[];
        totalChairs: number;
        groups: string[];
        tags: string[];
        clusterKey: string;
        sortLabel: string;
      }

      // Group unassigned guests by householdName
      const householdMap = new Map<string, { members: any[]; headcount: number; sortLabel: string }>();
      let soloCounter = 0;

      for (const guest of unassignedGuests) {
        const guestHeadcount = metadataByGuest.get(guest)?.partySize || 1;
        const household =
          guest.householdName && typeof guest.householdName === 'string'
            ? guest.householdName.trim()
            : '';

        if (household) {
          const existing = householdMap.get(household);
          if (existing) {
            existing.members.push(guest);
            existing.headcount += guestHeadcount;
          } else {
            householdMap.set(household, {
              members: [guest],
              headcount: guestHeadcount,
              sortLabel: household,
            });
          }
        } else {
          soloCounter++;
          householdMap.set(`__solo_${guest.id || soloCounter}__`, {
            members: [guest],
            headcount: guestHeadcount,
            sortLabel: guest.guestName || '',
          });
        }
      }

      const householdUnits: HouseholdUnit[] = Array.from(householdMap.entries()).map(
        ([key, bucket]) => {
          const groupSet = new Set<string>();
          const tagSet = new Set<string>();

          for (const g of bucket.members) {
            const meta = metadataByGuest.get(g);
            const pg = meta ? meta.partyGroup : extractNormalizedPartyGroup(g);
            if (pg) groupSet.add(pg);
            const gTags = meta ? meta.partyTags : extractNormalizedPartyTags(g);
            for (const tag of gTags) {
              tagSet.add(tag);
            }
          }

          const groups = Array.from(groupSet).sort();
          const tags = Array.from(tagSet).sort();
          const clusterKey =
            groups.length > 0
              ? `group:${groups[0]}`
              : tags.length > 0
                ? `tag:${tags[0]}`
                : '';

          return {
            key,
            isNamedHousehold: !key.startsWith('__solo_'),
            guests: bucket.members,
            totalChairs: bucket.headcount,
            groups,
            tags,
            clusterKey,
            sortLabel: bucket.sortLabel,
          };
        }
      );

      const plannedAssignments: PlannedSeatUpdate[] = [];
      const partialMemberSeatRows: Array<{ id: string; tableId: string | null; seatNumber: number | null }> = [];
      const partialMemberUpdatesByGuestId = new Map<
        string,
        Map<string, { tableId: string; seatNumber: number | null }>
      >();

      const computeAffinityScore = (
        table: TableState,
        groups: readonly string[],
        tags: readonly string[]
      ): number => {
        let score = 0;
        for (const g of groups) {
          if (table.groups.has(g)) score += 200;
        }
        for (const tag of tags) {
          if (table.tags.has(tag)) score += 100;
        }
        return score;
      };

      const selectBestTable = (
        requiredChairs: number,
        groups: readonly string[],
        tags: readonly string[],
        preferLargerRemainingCapacity: boolean = false
      ): TableState | null => {
        const hasAffinityCriteria = groups.length > 0 || tags.length > 0;
        let bestTable: TableState | null = null;
        let bestAffinity = -1;

        for (const table of tableStates) {
          if (table.remainingCapacity < requiredChairs) {
            continue;
          }

          const affinity = hasAffinityCriteria
            ? computeAffinityScore(table, groups, tags)
            : 0;

          if (
            bestTable === null ||
            affinity > bestAffinity ||
            (affinity === bestAffinity &&
              (preferLargerRemainingCapacity
                ? table.remainingCapacity > bestTable.remainingCapacity
                : table.remainingCapacity < bestTable.remainingCapacity))
          ) {
            bestTable = table;
            bestAffinity = affinity;
          }
        }

        return bestTable;
      };

      const seatGuestAtTable = (guest: any, chosenTable: TableState) => {
        const meta = metadataByGuest.get(guest);
        const requiredChairs = meta ? meta.partySize : getGuestPartySize(guest);
        const allocation = chosenTable.allocatePartySeats(requiredChairs);
        chosenTable.remainingCapacity -= requiredChairs;

        const pg = meta ? meta.partyGroup : extractNormalizedPartyGroup(guest);
        if (pg) chosenTable.groups.add(pg);
        const gTags = meta ? meta.partyTags : extractNormalizedPartyTags(guest);
        for (const tag of gTags) {
          chosenTable.tags.add(tag);
        }

        if (meta?.isPartiallySeated && meta.unseatedMemberIds.length > 0) {
          const seatSequence: Array<number | null> = [
            allocation.primarySeat,
            ...allocation.plusOneSeats,
          ];
          const memberMap =
            partialMemberUpdatesByGuestId.get(guest.id) ??
            new Map<string, { tableId: string; seatNumber: number | null }>();
          meta.unseatedMemberIds.forEach((memberId, idx) => {
            const seatNum = seatSequence[idx] ?? null;
            partialMemberSeatRows.push({
              id: memberId,
              tableId: chosenTable.id,
              seatNumber: seatNum,
            });
            memberMap.set(memberId, { tableId: chosenTable.id, seatNumber: seatNum });
          });
          partialMemberUpdatesByGuestId.set(guest.id, memberMap);
          return;
        }

        plannedAssignments.push({
          guestId: guest.id,
          tableId: chosenTable.id,
          seatNumber: allocation.primarySeat,
          plusOneSeatNumbers: allocation.plusOneSeats,
        });
      };

      // Group HouseholdUnits by non-empty affinity cluster (`partyGroup` / `partyTags`) so
      // multi-unit friend/family/tag clusters pack together onto shared tables first when possible.
      const clusterBuckets = new Map<string, HouseholdUnit[]>();
      const remainingUnits: HouseholdUnit[] = [];

      for (const unit of householdUnits) {
        if (unit.clusterKey) {
          if (!clusterBuckets.has(unit.clusterKey)) {
            clusterBuckets.set(unit.clusterKey, []);
          }
          clusterBuckets.get(unit.clusterKey)!.push(unit);
        } else {
          remainingUnits.push(unit);
        }
      }

      const sortedClusters = Array.from(clusterBuckets.entries()).sort((a, b) => {
        const chairsA = a[1].reduce((s, u) => s + u.totalChairs, 0);
        const chairsB = b[1].reduce((s, u) => s + u.totalChairs, 0);
        if (chairsB !== chairsA) return chairsB - chairsA;
        return a[0].localeCompare(b[0]);
      });

      for (const [, clusterUnits] of sortedClusters) {
        const clusterTotalChairs = clusterUnits.reduce((s, u) => s + u.totalChairs, 0);
        if (clusterUnits.length > 1) {
          const allGroups = Array.from(new Set(clusterUnits.flatMap((u) => u.groups)));
          const allTags = Array.from(new Set(clusterUnits.flatMap((u) => u.tags)));
          const chosenTable = selectBestTable(clusterTotalChairs, allGroups, allTags, false);

          if (chosenTable) {
            for (const unit of clusterUnits) {
              for (const guest of unit.guests) {
                seatGuestAtTable(guest, chosenTable);
              }
            }
            continue;
          }
        }

        remainingUnits.push(...clusterUnits);
      }

      // Sort remaining HouseholdUnits in descending order of total attendee headcount (Best-Fit Decreasing + Affinity)
      remainingUnits.sort((a, b) => {
        if (b.totalChairs !== a.totalChairs) {
          return b.totalChairs - a.totalChairs;
        }
        if (a.clusterKey !== b.clusterKey) {
          return b.clusterKey.localeCompare(a.clusterKey);
        }
        return a.sortLabel.localeCompare(b.sortLabel);
      });

      const unplacedUnits: HouseholdUnit[] = [];

      // Phase 1: Intact Household Placement (Affinity-Aware Best-Fit Decreasing)
      for (const unit of remainingUnits) {
        const chosenTable = selectBestTable(unit.totalChairs, unit.groups, unit.tags, false);

        if (chosenTable) {
          for (const guest of unit.guests) {
            seatGuestAtTable(guest, chosenTable);
          }
        } else {
          unplacedUnits.push(unit);
        }
      }

      // Phase 2: Split multi-invitation household groups across open tables (unless keepHouseholdsIntact is enabled),
      // NEVER splitting an individual InvitationCode party across separate tables.
      if (unplacedUnits.length > 0) {
        for (const unit of unplacedUnits) {
          if (keepHouseholdsIntact && unit.isNamedHousehold && unit.guests.length > 1) {
            continue;
          }

          for (const guest of unit.guests) {
            const meta = metadataByGuest.get(guest);
            const requiredChairs = meta ? meta.partySize : getGuestPartySize(guest);
            const gGroups = meta
              ? meta.partyGroups
              : (() => {
                const pg = extractNormalizedPartyGroup(guest);
                return pg ? [pg] : [];
              })();
            const gTags = meta ? meta.partyTags : extractNormalizedPartyTags(guest);

            const chosenTable = selectBestTable(requiredChairs, gGroups, gTags, true);
            if (!chosenTable) {
              continue;
            }

            seatGuestAtTable(guest, chosenTable);
          }
        }
      }

      // Execute single batch raw SQL update and bulk audit snapshot inside transaction
      const guestById = new Map<string, any>(unassignedGuests.map((g: any) => [g.id, g]));
      const updatedFullGuests = await this.applyBatchSeatUpdates(
        client,
        plannedAssignments,
        guestById,
        'autoAssign',
        author
      );

      const updatedPartialGuests: any[] = [];
      if (partialMemberSeatRows.length > 0) {
        await this.persistMemberTableSeats(client, partialMemberSeatRows);
        const partialLegacyUpdates: PlannedSeatUpdate[] = [];
        const partialAuditRecords: Array<{
          entityId: string;
          data: {
            tableId: string | null;
            seatNumber: number | null;
            plusOneSeatNumbers?: number[];
            action: BatchSeatAuditAction;
          };
        }> = [];

        for (const [guestId, memberMap] of partialMemberUpdatesByGuestId.entries()) {
          const guest = guestById.get(guestId);
          if (!guest) continue;
          const nextMembers = (Array.isArray(guest.members) ? guest.members : []).map((m: any) => {
            const ov = m?.id ? memberMap.get(m.id) : undefined;
            return ov ? { ...m, tableId: ov.tableId, seatNumber: ov.seatNumber } : m;
          });
          const synced = this.computeSyncedInvitationLegacyFields(guest, nextMembers);
          partialLegacyUpdates.push({
            guestId,
            tableId: synced.tableId,
            seatNumber: synced.seatNumber,
            plusOneSeatNumbers: synced.plusOneSeatNumbers,
          });
          partialAuditRecords.push({
            entityId: guestId,
            data: {
              tableId: synced.tableId,
              seatNumber: synced.seatNumber,
              ...(synced.plusOneSeatNumbers.length > 0
                ? { plusOneSeatNumbers: synced.plusOneSeatNumbers }
                : {}),
              action: 'autoAssign',
            },
          });
          updatedPartialGuests.push({
            ...guest,
            tableId: synced.tableId,
            seatNumber: synced.seatNumber,
            plusOneSeatNumbers: synced.plusOneSeatNumbers,
            members: nextMembers,
          });
        }

        if (partialLegacyUpdates.length > 0) {
          await this.bulkUpdateInvitationCodeSeats(client, partialLegacyUpdates);
          await createBatchAuditSnapshots('InvitationCode', partialAuditRecords, author, client);
        }
      }

      const updatedGuests = [...updatedFullGuests, ...updatedPartialGuests];
      const assignedCount = updatedGuests.reduce(
        (sum: number, g: any) => sum + (partySizeById.get(g.id) || getGuestPartySize(g)),
        0
      );
      const unassignedCount = Math.max(0, totalPoolHeadcount - assignedCount);

      return {
        assignedCount,
        unassignedCount,
        assignedGuests: updatedGuests,
      };
    });
  }
}
