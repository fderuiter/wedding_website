'use client';

import { useReducer, useEffect, useLayoutEffect, useRef, useCallback, useContext, useMemo } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { SeatingTableDTO } from '../schemas';
import { InvitationCodeDTO } from '@/features/registry';
import { useToast } from '@/components/ui/ToastProvider';
import {
  ADMIN_SEATING_QUERY_KEY,
  invalidateSeatingAndMilestoneCaches,
  subscribeToAdminCacheSync,
} from '@/lib/adminCacheSync';
import {
  repackTableSeatNumbers,
  resolveDetailedSeatAssignments,
} from '../seatLayout';
import {
  getAttendingHouseholdMembersForSeating,
  getDefaultShapeDimensions,
  getGuestPartySize,
  getGuestsHeadcount,
  getHouseholdSeatingProgress,
  isGuestEligibleForSeating,
  isLandmarkTable,
  isLandmarkTableShape,
  syncGuestMemberSeatNumbers,
} from '../utils/seatingHelpers';
import type { AssignSeatOptions } from '../admin.service';
import { withBasePath } from '@/lib/basePath';

function useOptionalToast() {
  try {
    return useToast();
  } catch {
    return null;
  }
}

interface MemberSeatSnapshot {
  memberId: string;
  tableId: string | null;
  seatNumber: number | null;
}

interface GuestSeatSnapshot {
  invitationCodeId: string;
  tableId: string | null;
  seatNumber: number | null;
  plusOneSeatNumbers?: number[];
  memberAssignments?: MemberSeatSnapshot[];
}

interface SeatingUndoSnapshot {
  label: string;
  assignments: GuestSeatSnapshot[];
}

export interface SeatingState {
  tables: SeatingTableDTO[];
  guests: InvitationCodeDTO[];
  isLoading: boolean;
  error: string | null;
  undoStack?: SeatingUndoSnapshot[];
  hiddenSampleTableCount?: number;
  hiddenSampleGuestCount?: number;
}

type SeatingAction =
  | { type: 'INIT_DATA'; payload: { tables: SeatingTableDTO[]; guests: InvitationCodeDTO[] } }
  | { type: 'SET_LOADING'; payload: boolean }
  | { type: 'SET_ERROR'; payload: string | null }
  | {
    type: 'ASSIGN_GUEST_OPTIMISTIC';
    payload: {
      guestId: string;
      tableId: string | null;
      seatNumber: number | null;
      plusOneSeatNumbers?: number[];
      members?: InvitationCodeDTO['members'];
      peerUpdate?: {
        guestId: string;
        tableId: string | null;
        seatNumber: number | null;
        plusOneSeatNumbers?: number[];
        members?: InvitationCodeDTO['members'];
      } | null;
      pushUndo?: boolean;
      snapshotLabel?: string;
    };
  }
  | {
    type: 'CONFIRM_ASSIGN_GUEST';
    payload: InvitationCodeDTO & {
      displacedGuests?: InvitationCodeDTO[];
      updatedGuests?: InvitationCodeDTO[];
    };
  }
  | {
    type: 'REVERT_ASSIGN_GUEST';
    payload: {
      guestId: string;
      tableId?: string | null;
      seatNumber?: number | null;
      plusOneSeatNumbers?: number[];
      members?: InvitationCodeDTO['members'];
      displacedGuest?: {
        guestId: string;
        tableId?: string | null;
        seatNumber?: number | null;
        plusOneSeatNumbers?: number[];
        members?: InvitationCodeDTO['members'];
      } | null;
      popUndo?: boolean;
    };
  }
  | {
    type: 'APPLY_AUTO_ASSIGN';
    payload: {
      assignedGuests: Array<{
        id: string;
        tableId?: string | null;
        seatNumber?: number | null;
        plusOneSeatNumbers?: number[];
        [key: string]: any;
      }>;
    };
  }
  | {
    type: 'ASSIGN_BATCH_OPTIMISTIC';
    payload: {
      updates: GuestSeatSnapshot[];
      snapshotLabel: string;
      pushUndo?: boolean;
    };
  }
  | {
    type: 'CONFIRM_BATCH_ASSIGN';
    payload: {
      updatedGuests: Array<{
        id: string;
        tableId?: string | null;
        seatNumber?: number | null;
        plusOneSeatNumbers?: number[];
        [key: string]: any;
      }>;
    };
  }
  | {
    type: 'REVERT_BATCH_ASSIGN';
    payload: {
      previousAssignments: GuestSeatSnapshot[];
      popUndo?: boolean;
      restoreUndoSnapshot?: SeatingUndoSnapshot | null;
    };
  }
  | {
    type: 'APPLY_UNDO_OPTIMISTIC';
  }
  | { type: 'CREATE_TABLE'; payload: SeatingTableDTO }
  | { type: 'UPDATE_TABLE'; payload: SeatingTableDTO }
  | { type: 'UPDATE_TABLE_POSITION'; payload: { tableId: string; x: number; y: number } }
  | { type: 'REVERT_TABLE_POSITION'; payload: { tableId: string; x: number; y: number } }
  | { type: 'UPDATE_TABLE_ROTATION'; payload: { tableId: string; rotation: number } }
  | { type: 'REVERT_TABLE_ROTATION'; payload: { tableId: string; rotation: number } }
  | { type: 'DELETE_TABLE'; payload: { tableId: string } }
  | {
    type: 'REVERT_DELETE_TABLE';
    payload: {
      table: SeatingTableDTO;
      affectedGuests: Array<{
        id: string;
        tableId?: string | null;
        seatNumber?: number | null;
        plusOneSeatNumbers?: number[];
        memberAssignments?: MemberSeatSnapshot[];
      }>;
      previousUndoStack?: SeatingUndoSnapshot[];
    };
  };

function extractArrayPayload<T>(json: unknown): T[] {
  if (Array.isArray(json)) return json as T[];
  if (json && typeof json === 'object') {
    const record = json as { items?: unknown; data?: unknown };
    if (Array.isArray(record.items)) {
      return record.items as T[];
    }
    if (
      record.data &&
      typeof record.data === 'object' &&
      Array.isArray((record.data as { items?: unknown }).items)
    ) {
      return (record.data as { items: T[] }).items;
    }
    if (Array.isArray(record.data)) {
      return record.data as T[];
    }
  }
  return [];
}

function dedupeById<T extends { id?: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    if (item && typeof item.id === 'string') {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
    }
    result.push(item);
  }
  return result;
}

function extractNumericMeta(json: unknown, key: 'total' | 'totalPages' | 'limit'): number | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const record = json as Record<string, unknown>;
  const direct = record[key];
  if (typeof direct === 'number' && Number.isInteger(direct)) {
    return direct;
  }
  const metaObj = record.meta;
  if (metaObj && typeof metaObj === 'object' && !Array.isArray(metaObj)) {
    const metaVal = (metaObj as Record<string, unknown>)[key];
    if (typeof metaVal === 'number' && Number.isInteger(metaVal)) {
      return metaVal;
    }
  }
  const nestedData = record.data;
  if (nestedData && typeof nestedData === 'object' && !Array.isArray(nestedData)) {
    const nestedRecord = nestedData as Record<string, unknown>;
    const nested = nestedRecord[key];
    if (typeof nested === 'number' && Number.isInteger(nested)) {
      return nested;
    }
    const nestedMeta = nestedRecord.meta;
    if (nestedMeta && typeof nestedMeta === 'object' && !Array.isArray(nestedMeta)) {
      const nestedMetaVal = (nestedMeta as Record<string, unknown>)[key];
      if (typeof nestedMetaVal === 'number' && Number.isInteger(nestedMetaVal)) {
        return nestedMetaVal;
      }
    }
  }
  return null;
}

function detectRemainingPageCount(
  res: Response,
  json: unknown,
  firstBatchLength: number
): {
  needsPagination: boolean;
  totalCount: number | null;
} {
  const hasHeaders = Boolean(res.headers && typeof res.headers.get === 'function');
  const rawTotal = hasHeaders ? res.headers.get('X-Total-Count') : null;
  const parsedHeaderTotal = rawTotal !== null ? Number(rawTotal) : NaN;
  const bodyTotal = extractNumericMeta(json, 'total');
  const resolvedTotal = Number.isInteger(parsedHeaderTotal) ? parsedHeaderTotal : bodyTotal;

  if (resolvedTotal !== null) {
    if (resolvedTotal > firstBatchLength) {
      return { needsPagination: true, totalCount: resolvedTotal };
    }
    if (resolvedTotal >= firstBatchLength && firstBatchLength > 0) {
      return { needsPagination: false, totalCount: resolvedTotal };
    }
    if (resolvedTotal === 0 && firstBatchLength === 0) {
      return { needsPagination: false, totalCount: 0 };
    }
  }

  if (hasHeaders && res.headers.get('X-Has-Next-Page') === 'true') {
    return { needsPagination: true, totalCount: null };
  }

  const rawTotalPages = hasHeaders ? res.headers.get('X-Total-Pages') : null;
  const parsedTotalPages = rawTotalPages !== null ? Number(rawTotalPages) : NaN;
  const bodyTotalPages = extractNumericMeta(json, 'totalPages');
  const resolvedTotalPages = Number.isInteger(parsedTotalPages)
    ? parsedTotalPages
    : bodyTotalPages;
  if (resolvedTotalPages !== null && resolvedTotalPages > 1) {
    return { needsPagination: true, totalCount: null };
  }

  return { needsPagination: false, totalCount: null };
}

async function fetchRemainingPages<T extends { id?: string }>(
  endpoint: string,
  firstBatch: T[],
  totalCount: number | null
): Promise<T[]> {
  const PAGE_LIMIT = 100;

  // Re-fetch from skip=0 with deterministic primary-key ordering (`orderBy=id&orderDir=asc`)
  // so records sharing identical `createdAt` timestamps in PostgreSQL cannot shift across pages.
  if (totalCount !== null && totalCount > firstBatch.length) {
    const offsets: number[] = [];
    for (let skip = 0; skip < totalCount; skip += PAGE_LIMIT) {
      offsets.push(skip);
    }
    const pageResponses = await Promise.all(
      offsets.map((skip, idx) =>
        fetch(
          withBasePath(
            `${endpoint}?page=${idx + 1}&skip=${skip}&limit=${PAGE_LIMIT}&orderBy=id&orderDir=asc`
          )
        )
      )
    );
    for (const r of pageResponses) {
      if (!r.ok) {
        throw new Error('Failed to load seating chart data.');
      }
    }
    const pagePayloads = await Promise.all(pageResponses.map((r) => r.json()));
    const combined: T[] = [];
    for (const payload of pagePayloads) {
      combined.push(...extractArrayPayload<T>(payload));
    }
    combined.push(...firstBatch);
    return dedupeById(combined);
  }

  const combined: T[] = [];
  let skip = 0;
  let page = 1;
  // Sequential fallback when X-Has-Next-Page is present without X-Total-Count
  while (true) {
    const nextRes = await fetch(
      withBasePath(
        `${endpoint}?page=${page}&skip=${skip}&limit=${PAGE_LIMIT}&orderBy=id&orderDir=asc`
      )
    );
    if (!nextRes.ok) {
      throw new Error('Failed to load seating chart data.');
    }
    const nextJson = await nextRes.json();
    const nextBatch = extractArrayPayload<T>(nextJson);
    if (nextBatch.length === 0) break;
    combined.push(...nextBatch);
    skip += nextBatch.length;
    page += 1;
    const stillHasNext =
      nextRes.headers && typeof nextRes.headers.get === 'function'
        ? nextRes.headers.get('X-Has-Next-Page') === 'true'
        : false;
    if (!stillHasNext || nextBatch.length < PAGE_LIMIT) {
      break;
    }
  }
  combined.push(...firstBatch);
  return dedupeById(combined);
}

async function fetchRemainingCatalogPages<T extends { id?: string }>(
  endpoint: string,
  firstBatch: T[],
  totalCount: number | null,
  initialLimit: number
): Promise<T[]> {
  const pageLimit = Math.min(1000, Math.max(1, initialLimit));

  // Re-fetch catalog pages ordered deterministically by unique `code` (`orderBy=code&orderDir=asc`)
  if (totalCount !== null && totalCount > firstBatch.length) {
    const totalPages = Math.ceil(totalCount / pageLimit);
    const pages = Array.from({ length: totalPages }, (_, idx) => idx + 1);
    const pageResponses = await Promise.all(
      pages.map((page) =>
        fetch(
          withBasePath(`${endpoint}?page=${page}&limit=${pageLimit}&orderBy=code&orderDir=asc`)
        )
      )
    );
    for (const r of pageResponses) {
      if (!r.ok) {
        throw new Error('Failed to load seating chart data.');
      }
    }
    const pagePayloads = await Promise.all(pageResponses.map((r) => r.json()));
    const combined: T[] = [];
    for (const payload of pagePayloads) {
      combined.push(...extractArrayPayload<T>(payload));
    }
    combined.push(...firstBatch);
    return dedupeById(combined);
  }

  const combined: T[] = [];
  let page = 1;
  while (true) {
    const nextRes = await fetch(
      withBasePath(`${endpoint}?page=${page}&limit=${pageLimit}&orderBy=code&orderDir=asc`)
    );
    if (!nextRes.ok) {
      throw new Error('Failed to load seating chart data.');
    }
    const nextJson = await nextRes.json();
    const nextBatch = extractArrayPayload<T>(nextJson);
    if (nextBatch.length === 0) break;
    combined.push(...nextBatch);
    const bodyTotalPages = extractNumericMeta(nextJson, 'totalPages');
    const headerTotalPages =
      nextRes.headers && typeof nextRes.headers.get === 'function'
        ? Number(nextRes.headers.get('X-Total-Pages'))
        : NaN;
    const resolvedTotalPages = Number.isInteger(headerTotalPages)
      ? headerTotalPages
      : bodyTotalPages;
    if (
      (resolvedTotalPages !== null && page >= resolvedTotalPages) ||
      nextBatch.length < pageLimit
    ) {
      break;
    }
    page += 1;
  }
  combined.push(...firstBatch);
  return dedupeById(combined);
}

/**
 * Merges `tables[].invitationCodes` into `guestsList` so seated guests included on table payloads
 * are never lost if absent from a paginated guest response.
 */
function mergeTableOccupantsIntoGuests(
  tablesList: SeatingTableDTO[],
  guestsList: InvitationCodeDTO[]
): InvitationCodeDTO[] {
  const guestMap = new Map<string, InvitationCodeDTO>();
  const orderedIds: string[] = [];

  for (const guest of guestsList || []) {
    if (!guest?.id) continue;
    if (!guestMap.has(guest.id)) {
      orderedIds.push(guest.id);
    }
    guestMap.set(guest.id, guest);
  }

  for (const table of tablesList || []) {
    if (!table?.invitationCodes) continue;
    for (const tableGuest of table.invitationCodes) {
      if (!tableGuest?.id) continue;
      const existing = guestMap.get(tableGuest.id);
      if (!existing) {
        orderedIds.push(tableGuest.id);
        guestMap.set(tableGuest.id, {
          ...tableGuest,
          tableId: tableGuest.tableId ?? table.id,
        });
      } else if (existing.tableId === undefined) {
        guestMap.set(tableGuest.id, {
          ...tableGuest,
          ...existing,
          tableId: table.id,
          seatNumber: existing.seatNumber ?? tableGuest.seatNumber ?? null,
        });
      }
    }
  }

  return orderedIds.map((id) => guestMap.get(id)!);
}

function guestHasExplicitMemberTables(guest: InvitationCodeDTO): boolean {
  return (
    Array.isArray(guest.members) &&
    guest.members.some((m) => typeof m.tableId === 'string' && m.tableId.length > 0)
  );
}

function guestHasMemberAtTable(guest: InvitationCodeDTO, tableId: string): boolean {
  if (Array.isArray(guest.members) && guest.members.length > 0) {
    const attending = getAttendingHouseholdMembersForSeating(guest);
    const hasExplicit = attending.some(
      (m) => typeof m.tableId === 'string' && m.tableId.length > 0
    );
    if (hasExplicit) {
      return attending.some((m) => m.tableId === tableId);
    }
  }
  return guest.tableId === tableId;
}

function collectClaimedSeatsByTable(
  assignments: ReadonlyArray<GuestSeatSnapshot>
): Map<string, Set<number>> {
  const claimedSeatsByTable = new Map<string, Set<number>>();
  const addSeat = (tid: string, seat: number) => {
    let tableSet = claimedSeatsByTable.get(tid);
    if (!tableSet) {
      tableSet = new Set<number>();
      claimedSeatsByTable.set(tid, tableSet);
    }
    tableSet.add(seat);
  };

  for (const a of assignments) {
    if (Array.isArray(a.memberAssignments) && a.memberAssignments.length > 0) {
      for (const ma of a.memberAssignments) {
        if (ma.tableId && typeof ma.seatNumber === 'number') {
          addSeat(ma.tableId, ma.seatNumber);
        }
      }
      continue;
    }
    if (a.tableId) {
      if (typeof a.seatNumber === 'number') {
        addSeat(a.tableId, a.seatNumber);
      }
      if (Array.isArray(a.plusOneSeatNumbers)) {
        for (const ps of a.plusOneSeatNumbers) {
          if (typeof ps === 'number') addSeat(a.tableId, ps);
        }
      }
    }
  }

  return claimedSeatsByTable;
}

function unseatGuestsAtTable(
  guests: InvitationCodeDTO[],
  tableId: string
): InvitationCodeDTO[] {
  return guests.map((g) => {
    if (Array.isArray(g.members) && g.members.length > 0) {
      const hasMemberAtTable = g.members.some((m) => m.tableId === tableId);
      if (hasMemberAtTable) {
        const nextMembers = g.members.map((m) =>
          m.tableId === tableId ? { ...m, tableId: null, seatNumber: null } : m
        );
        const synced = computeSyncedGuestLegacyFields(g, nextMembers);
        return {
          ...g,
          tableId: synced.tableId,
          seatNumber: synced.seatNumber,
          plusOneSeatNumbers: synced.plusOneSeatNumbers,
          members: nextMembers,
        };
      }
    }
    return g.tableId === tableId
      ? syncGuestMemberSeatNumbers(
        { ...g, tableId: null, seatNumber: null, plusOneSeatNumbers: [] },
        null,
        null,
        []
      )
      : g;
  });
}

function pruneUndoStackForTable(
  stack: SeatingUndoSnapshot[] | undefined,
  deletedTableId: string
): SeatingUndoSnapshot[] {
  if (!stack || stack.length === 0) {
    return [];
  }
  const pruned: SeatingUndoSnapshot[] = [];
  for (const snapshot of stack) {
    const remainingAssignments = snapshot.assignments.filter(
      (a) =>
        a.tableId !== deletedTableId &&
        !(
          Array.isArray(a.memberAssignments) &&
          a.memberAssignments.some((ma) => ma.tableId === deletedTableId)
        )
    );
    if (remainingAssignments.length > 0) {
      pruned.push(
        remainingAssignments.length === snapshot.assignments.length
          ? snapshot
          : { ...snapshot, assignments: remainingAssignments }
      );
    }
  }
  return pruned;
}

function captureMemberSnapshots(guest: InvitationCodeDTO): MemberSeatSnapshot[] | undefined {
  if (!Array.isArray(guest.members) || guest.members.length === 0) return undefined;
  const attending = getAttendingHouseholdMembersForSeating(guest);
  const hasExplicit = attending.some(
    (m) => typeof m.tableId === 'string' && m.tableId.length > 0
  );
  const attIdSet = new Set(attending.map((m) => m.id).filter(Boolean));
  return guest.members
    .filter((m) => Boolean(m.id))
    .map((m) => ({
      memberId: m.id,
      tableId: hasExplicit
        ? (m.tableId ?? null)
        : attIdSet.has(m.id)
          ? (guest.tableId ?? null)
          : null,
      seatNumber: m.seatNumber ?? null,
    }));
}

function computeSyncedGuestLegacyFields(
  guest: InvitationCodeDTO,
  nextMembers: NonNullable<InvitationCodeDTO['members']>
): {
  tableId: string | null;
  seatNumber: number | null;
  plusOneSeatNumbers: number[];
} {
  const attending = getAttendingHouseholdMembersForSeating({ ...guest, members: nextMembers });
  const seated = attending.filter((m) => typeof m.tableId === 'string' && m.tableId.length > 0);
  if (seated.length === 0) {
    return { tableId: null, seatNumber: null, plusOneSeatNumbers: [] };
  }
  const primary = attending[0];
  const syncedTableId =
    typeof primary?.tableId === 'string' && primary.tableId.length > 0
      ? primary.tableId
      : (seated[0].tableId as string);
  const sameTable = attending.filter((m) => m.tableId === syncedTableId);
  const primarySeat =
    primary?.tableId === syncedTableId
      ? (typeof primary.seatNumber === 'number' ? primary.seatNumber : null)
      : (typeof sameTable[0]?.seatNumber === 'number' ? sameTable[0].seatNumber : null);
  const plusOneSeatNumbers = attending
    .slice(1)
    .filter(
      (m) =>
        m.tableId === syncedTableId &&
        typeof m.seatNumber === 'number' &&
        Number.isInteger(m.seatNumber) &&
        m.seatNumber >= 1
    )
    .map((m) => m.seatNumber as number);
  return { tableId: syncedTableId, seatNumber: primarySeat, plusOneSeatNumbers };
}

/**
 * Synchronizes tables' nested invitationCodes with guest assignments in a single pass O(G + T).
 */
function syncTablesWithGuests(
  tablesList: SeatingTableDTO[],
  guestsList: InvitationCodeDTO[]
): SeatingTableDTO[] {
  const mergedGuests = mergeTableOccupantsIntoGuests(tablesList, guestsList);
  const guestsByTableMap = new Map<string, InvitationCodeDTO[]>();
  for (const guest of mergedGuests) {
    const progress = getHouseholdSeatingProgress(guest);
    const tableIds =
      progress.seatedTableIds.length > 0
        ? progress.seatedTableIds
        : guest.tableId
          ? [guest.tableId]
          : [];
    for (const tid of tableIds) {
      const existing = guestsByTableMap.get(tid);
      if (existing) {
        existing.push(guest);
      } else {
        guestsByTableMap.set(tid, [guest]);
      }
    }
  }

  return tablesList.map((t) => {
    const assigned = guestsByTableMap.get(t.id) ? [...guestsByTableMap.get(t.id)!] : [];
    assigned.sort((a, b) => (a.seatNumber ?? 999) - (b.seatNumber ?? 999));
    return {
      ...t,
      invitationCodes: assigned,
    };
  });
}

function areGuestArraysIdentical(
  prev: ReadonlyArray<InvitationCodeDTO> | undefined,
  next: ReadonlyArray<InvitationCodeDTO> | undefined
): boolean {
  if (prev === next) return true;
  const prevLen = prev?.length ?? 0;
  const nextLen = next?.length ?? 0;
  if (prevLen !== nextLen) return false;
  for (let i = 0; i < prevLen; i++) {
    if (prev![i] !== next![i]) return false;
  }
  return true;
}

function reconcileSyncedTables(
  prevTables: SeatingTableDTO[],
  syncedTables: SeatingTableDTO[]
): SeatingTableDTO[] {
  if (prevTables.length === 0) return syncedTables;
  const prevById = new Map<string, SeatingTableDTO>();
  for (const prev of prevTables) {
    prevById.set(prev.id, prev);
  }

  return syncedTables.map((next) => {
    const prev = prevById.get(next.id);
    if (!prev) return next;
    if (!areGuestArraysIdentical(prev.invitationCodes, next.invitationCodes)) {
      return next;
    }
    const prevRecord = prev as Record<string, unknown>;
    const nextRecord = next as Record<string, unknown>;
    const prevKeys = Object.keys(prevRecord);
    const nextKeys = Object.keys(nextRecord);
    if (prevKeys.length !== nextKeys.length) return next;
    for (const key of nextKeys) {
      if (key === 'invitationCodes') continue;
      if (!Object.is(prevRecord[key], nextRecord[key])) {
        return next;
      }
    }
    return prev;
  });
}

export const initialSeatingState: SeatingState = {
  tables: [],
  guests: [],
  isLoading: true,
  error: null,
  undoStack: [],
  hiddenSampleTableCount: 0,
  hiddenSampleGuestCount: 0,
};

/**
 * Pure state reducer governing all seating transitions, table updates, and granular assignment rollbacks.
 */
export function seatingReducer(state: SeatingState, action: SeatingAction): SeatingState {
  switch (action.type) {
    case 'INIT_DATA': {
      const rawTables = action.payload.tables || [];
      const allMergedGuests = mergeTableOccupantsIntoGuests(
        rawTables,
        action.payload.guests || []
      );
      const sampleTableIds = new Set<string>();
      const realTables: SeatingTableDTO[] = [];
      for (const table of rawTables) {
        if (table.isSample === true) {
          sampleTableIds.add(table.id);
        } else {
          realTables.push({
            ...table,
            invitationCodes: (table.invitationCodes || []).filter((g) => g.isSample !== true),
          });
        }
      }

      let hiddenSampleGuestCount = 0;
      const realGuests: InvitationCodeDTO[] = [];
      for (const guest of allMergedGuests) {
        if (guest.isSample === true) {
          hiddenSampleGuestCount += 1;
          continue;
        }
        if (guest.tableId && sampleTableIds.has(guest.tableId)) {
          realGuests.push({
            ...guest,
            tableId: null,
            seatNumber: null,
            plusOneSeatNumbers: [],
          });
        } else {
          realGuests.push(guest);
        }
      }

      const nextTables = syncTablesWithGuests(realTables, realGuests);
      return {
        ...state,
        tables: nextTables,
        guests: realGuests,
        hiddenSampleTableCount: sampleTableIds.size,
        hiddenSampleGuestCount,
        isLoading: false,
        error: null,
      };
    }

    case 'SET_LOADING':
      return {
        ...state,
        isLoading: action.payload,
      };

    case 'SET_ERROR':
      return {
        ...state,
        error: action.payload,
        isLoading: false,
      };

    case 'ASSIGN_GUEST_OPTIMISTIC': {
      const {
        guestId,
        tableId,
        seatNumber,
        plusOneSeatNumbers,
        members,
        peerUpdate,
        pushUndo,
        snapshotLabel,
      } = action.payload;
      const targetGuest = state.guests.find((g) => g.id === guestId);
      const peerGuest = peerUpdate
        ? state.guests.find((g) => g.id === peerUpdate.guestId)
        : undefined;

      let nextUndoStack = state.undoStack || [];
      if (pushUndo && targetGuest) {
        const targetMemberSnaps = captureMemberSnapshots(targetGuest);
        const undoAssignments: GuestSeatSnapshot[] = [
          {
            invitationCodeId: targetGuest.id,
            tableId: targetGuest.tableId ?? null,
            seatNumber: targetGuest.seatNumber ?? null,
            ...(Array.isArray(targetGuest.plusOneSeatNumbers) &&
            targetGuest.plusOneSeatNumbers.length > 0
              ? { plusOneSeatNumbers: targetGuest.plusOneSeatNumbers }
              : {}),
            ...(targetMemberSnaps ? { memberAssignments: targetMemberSnaps } : {}),
          },
        ];
        if (peerGuest && peerGuest.id !== targetGuest.id) {
          const peerMemberSnaps = captureMemberSnapshots(peerGuest);
          undoAssignments.push({
            invitationCodeId: peerGuest.id,
            tableId: peerGuest.tableId ?? null,
            seatNumber: peerGuest.seatNumber ?? null,
            ...(Array.isArray(peerGuest.plusOneSeatNumbers) &&
            peerGuest.plusOneSeatNumbers.length > 0
              ? { plusOneSeatNumbers: peerGuest.plusOneSeatNumbers }
              : {}),
            ...(peerMemberSnaps ? { memberAssignments: peerMemberSnaps } : {}),
          });
        }
        nextUndoStack = [
          ...nextUndoStack,
          {
            label: snapshotLabel || `Unassign ${targetGuest.guestName}`,
            assignments: undoAssignments,
          },
        ];
      }
      const nextGuests = state.guests.map((g) => {
        if (g.id === guestId) {
          const nextPlusOnes =
            plusOneSeatNumbers !== undefined
              ? plusOneSeatNumbers
              : !tableId
                ? []
                : g.plusOneSeatNumbers;
          const updated: InvitationCodeDTO = {
            ...g,
            tableId,
            seatNumber,
            ...(plusOneSeatNumbers !== undefined
              ? { plusOneSeatNumbers }
              : !tableId
                ? { plusOneSeatNumbers: [] }
                : {}),
            ...(members !== undefined ? { members } : {}),
          };
          return members !== undefined
            ? updated
            : syncGuestMemberSeatNumbers(updated, tableId, seatNumber, nextPlusOnes);
        }
        if (peerUpdate && g.id === peerUpdate.guestId) {
          const nextPeerPlusOnes =
            peerUpdate.plusOneSeatNumbers !== undefined
              ? peerUpdate.plusOneSeatNumbers
              : !peerUpdate.tableId
                ? []
                : g.plusOneSeatNumbers;
          const updatedPeer: InvitationCodeDTO = {
            ...g,
            tableId: peerUpdate.tableId,
            seatNumber: peerUpdate.seatNumber,
            ...(peerUpdate.plusOneSeatNumbers !== undefined
              ? { plusOneSeatNumbers: peerUpdate.plusOneSeatNumbers }
              : !peerUpdate.tableId
                ? { plusOneSeatNumbers: [] }
                : {}),
            ...(peerUpdate.members !== undefined ? { members: peerUpdate.members } : {}),
          };
          return peerUpdate.members !== undefined
            ? updatedPeer
            : syncGuestMemberSeatNumbers(
              updatedPeer,
              peerUpdate.tableId,
              peerUpdate.seatNumber,
              nextPeerPlusOnes
            );
        }
        if (!peerUpdate && !members && tableId && seatNumber && g.tableId === tableId) {
          const primaryCollides = g.seatNumber === seatNumber;
          const prevPlusOnes = Array.isArray(g.plusOneSeatNumbers) ? g.plusOneSeatNumbers : [];
          const plusOneCollides = prevPlusOnes.includes(seatNumber);
          const memberCollides =
            Array.isArray(g.members) && g.members.some((m) => m.seatNumber === seatNumber);
          if (primaryCollides || plusOneCollides || memberCollides) {
            const nextPrimary = primaryCollides ? null : (g.seatNumber ?? null);
            const nextPlusOnes = plusOneCollides
              ? prevPlusOnes.filter((s) => s !== seatNumber)
              : prevPlusOnes;
            const displaced: InvitationCodeDTO = {
              ...g,
              seatNumber: nextPrimary,
              ...(plusOneCollides ? { plusOneSeatNumbers: nextPlusOnes } : {}),
            };
            return syncGuestMemberSeatNumbers(displaced, g.tableId, nextPrimary, nextPlusOnes);
          }
        }
        return g;
      });

      const strippedTables = state.tables.map((t) => ({ ...t, invitationCodes: [] }));

      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(strippedTables, nextGuests)),
        undoStack: nextUndoStack,
      };
    }

    case 'CONFIRM_ASSIGN_GUEST': {
      const { displacedGuests, updatedGuests, ...primaryReturned } = action.payload;
      const returnedById = new Map<string, InvitationCodeDTO>();
      if (Array.isArray(updatedGuests)) {
        for (const item of updatedGuests) {
          if (item && item.id) {
            returnedById.set(item.id, item);
          }
        }
      }
      if (Array.isArray(displacedGuests)) {
        for (const item of displacedGuests) {
          if (item && item.id && !returnedById.has(item.id)) {
            returnedById.set(item.id, item);
          }
        }
      }
      if (primaryReturned && primaryReturned.id) {
        returnedById.set(primaryReturned.id, primaryReturned);
      }

      const nextGuests = state.guests.map((g) => {
        const returned = returnedById.get(g.id);
        if (!returned) return g;
        const merged: InvitationCodeDTO = { ...g, ...returned };
        const hasSplitMemberTables =
          Array.isArray(returned.members) &&
          returned.members.length > 0 &&
          returned.members.some(
            (m) => m.tableId !== undefined && (m.tableId ?? null) !== (merged.tableId ?? null)
          );
        if (hasSplitMemberTables) {
          return merged;
        }
        return syncGuestMemberSeatNumbers(
          merged,
          merged.tableId ?? null,
          merged.seatNumber ?? null,
          merged.plusOneSeatNumbers
        );
      });
      const strippedTables = state.tables.map((t) => ({ ...t, invitationCodes: [] }));
      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(strippedTables, nextGuests)),
      };
    }

    case 'REVERT_ASSIGN_GUEST': {
      const { guestId, tableId, seatNumber, plusOneSeatNumbers, members, displacedGuest, popUndo } =
        action.payload;
      const nextGuests = state.guests.map((g) => {
        if (g.id === guestId) {
          const nextTableId = tableId ?? null;
          const nextSeat = seatNumber ?? null;
          const nextPlusOnes = plusOneSeatNumbers !== undefined ? plusOneSeatNumbers : g.plusOneSeatNumbers;
          const reverted: InvitationCodeDTO = {
            ...g,
            tableId: nextTableId,
            seatNumber: nextSeat,
            ...(plusOneSeatNumbers !== undefined ? { plusOneSeatNumbers } : {}),
            ...(members !== undefined ? { members } : {}),
          };
          return members !== undefined
            ? reverted
            : syncGuestMemberSeatNumbers(reverted, nextTableId, nextSeat, nextPlusOnes);
        }
        if (displacedGuest && g.id === displacedGuest.guestId) {
          const nextTableId =
            displacedGuest.tableId !== undefined ? displacedGuest.tableId : (g.tableId ?? null);
          const nextSeat = displacedGuest.seatNumber ?? null;
          const nextPlusOnes =
            displacedGuest.plusOneSeatNumbers !== undefined
              ? displacedGuest.plusOneSeatNumbers
              : g.plusOneSeatNumbers;
          const revertedPeer: InvitationCodeDTO = {
            ...g,
            tableId: nextTableId,
            seatNumber: nextSeat,
            ...(displacedGuest.plusOneSeatNumbers !== undefined
              ? { plusOneSeatNumbers: displacedGuest.plusOneSeatNumbers }
              : {}),
            ...(displacedGuest.members !== undefined ? { members: displacedGuest.members } : {}),
          };
          return displacedGuest.members !== undefined
            ? revertedPeer
            : syncGuestMemberSeatNumbers(revertedPeer, nextTableId, nextSeat, nextPlusOnes);
        }
        return g;
      });

      const currentStack = state.undoStack || [];
      const nextUndoStack =
        popUndo && currentStack.length > 0 ? currentStack.slice(0, -1) : currentStack;
      const strippedTables = state.tables.map((t) => ({ ...t, invitationCodes: [] }));

      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(strippedTables, nextGuests)),
        undoStack: nextUndoStack,
      };
    }

    case 'APPLY_AUTO_ASSIGN': {
      const assignedMap = new Map<string, any>();
      for (const item of action.payload.assignedGuests) {
        if (item && item.id) {
          assignedMap.set(item.id, item);
        }
      }

      const previousAssignments: GuestSeatSnapshot[] = [];
      for (const guest of state.guests) {
        if (assignedMap.has(guest.id)) {
          const memberSnaps = captureMemberSnapshots(guest);
          previousAssignments.push({
            invitationCodeId: guest.id,
            tableId: guest.tableId ?? null,
            seatNumber: guest.seatNumber ?? null,
            ...(Array.isArray(guest.plusOneSeatNumbers) && guest.plusOneSeatNumbers.length > 0
              ? { plusOneSeatNumbers: guest.plusOneSeatNumbers }
              : {}),
            ...(memberSnaps ? { memberAssignments: memberSnaps } : {}),
          });
        }
      }

      const nextGuests = state.guests.map((guest) => {
        const update = assignedMap.get(guest.id);
        if (update) {
          const nextTableId = update.tableId !== undefined ? update.tableId : guest.tableId;
          const nextSeat = update.seatNumber !== undefined ? update.seatNumber : guest.seatNumber;
          const nextPlusOnes =
            update.plusOneSeatNumbers !== undefined
              ? update.plusOneSeatNumbers
              : guest.plusOneSeatNumbers;
          const merged: InvitationCodeDTO = {
            ...guest,
            ...update,
            tableId: nextTableId,
            seatNumber: nextSeat,
            ...(update.plusOneSeatNumbers !== undefined
              ? { plusOneSeatNumbers: update.plusOneSeatNumbers }
              : {}),
          };
          return Array.isArray(update.members) && update.members.length > 0
            ? merged
            : syncGuestMemberSeatNumbers(merged, nextTableId, nextSeat, nextPlusOnes);
        }
        return guest;
      });

      const currentStack = state.undoStack || [];
      const nextUndoStack =
        previousAssignments.length > 0
          ? [...currentStack, { label: 'Auto-Assign', assignments: previousAssignments }]
          : currentStack;
      const strippedTables = state.tables.map((t) => ({ ...t, invitationCodes: [] }));

      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(strippedTables, nextGuests)),
        undoStack: nextUndoStack,
      };
    }

    case 'ASSIGN_BATCH_OPTIMISTIC': {
      const { updates, snapshotLabel, pushUndo = true } = action.payload;
      const updateMap = new Map<string, GuestSeatSnapshot>();
      for (const u of updates) {
        updateMap.set(u.invitationCodeId, u);
      }

      const previousAssignments: GuestSeatSnapshot[] = [];
      for (const guest of state.guests) {
        if (updateMap.has(guest.id)) {
          const memberSnaps = captureMemberSnapshots(guest);
          previousAssignments.push({
            invitationCodeId: guest.id,
            tableId: guest.tableId ?? null,
            seatNumber: guest.seatNumber ?? null,
            ...(Array.isArray(guest.plusOneSeatNumbers) && guest.plusOneSeatNumbers.length > 0
              ? { plusOneSeatNumbers: guest.plusOneSeatNumbers }
              : {}),
            ...(memberSnaps ? { memberAssignments: memberSnaps } : {}),
          });
        }
      }

      const nextGuests = state.guests.map((guest) => {
        const upd = updateMap.get(guest.id);
        if (upd) {
          const nextPlusOnes = upd.tableId ? (upd.plusOneSeatNumbers ?? []) : [];
          if (
            Array.isArray(upd.memberAssignments) &&
            upd.memberAssignments.length > 0 &&
            Array.isArray(guest.members) &&
            guest.members.length > 0
          ) {
            const overrideById = new Map(upd.memberAssignments.map((ma) => [ma.memberId, ma]));
            const nextMembers = guest.members.map((m) => {
              const ov = m.id ? overrideById.get(m.id) : undefined;
              return ov ? { ...m, tableId: ov.tableId, seatNumber: ov.seatNumber } : m;
            });
            return {
              ...guest,
              tableId: upd.tableId,
              seatNumber: upd.seatNumber,
              plusOneSeatNumbers: nextPlusOnes,
              members: nextMembers,
            };
          }
          const updated: InvitationCodeDTO = {
            ...guest,
            tableId: upd.tableId,
            seatNumber: upd.seatNumber,
            plusOneSeatNumbers: nextPlusOnes,
          };
          return syncGuestMemberSeatNumbers(updated, upd.tableId, upd.seatNumber, nextPlusOnes);
        }
        return guest;
      });

      const currentStack = state.undoStack || [];
      const nextUndoStack =
        pushUndo && previousAssignments.length > 0
          ? [...currentStack, { label: snapshotLabel, assignments: previousAssignments }]
          : currentStack;
      const strippedTables = state.tables.map((t) => ({ ...t, invitationCodes: [] }));

      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(strippedTables, nextGuests)),
        undoStack: nextUndoStack,
      };
    }

    case 'CONFIRM_BATCH_ASSIGN': {
      const updatedMap = new Map<string, any>();
      for (const item of action.payload.updatedGuests) {
        if (item && item.id) {
          updatedMap.set(item.id, item);
        }
      }
      const nextGuests = state.guests.map((guest) => {
        const upd = updatedMap.get(guest.id);
        if (upd) {
          const nextTableId = upd.tableId !== undefined ? upd.tableId : guest.tableId;
          const nextSeat = upd.seatNumber !== undefined ? upd.seatNumber : guest.seatNumber;
          const nextPlusOnes =
            upd.plusOneSeatNumbers !== undefined
              ? upd.plusOneSeatNumbers
              : guest.plusOneSeatNumbers;
          const merged: InvitationCodeDTO = {
            ...guest,
            ...upd,
            tableId: nextTableId,
            seatNumber: nextSeat,
            ...(upd.plusOneSeatNumbers !== undefined
              ? { plusOneSeatNumbers: upd.plusOneSeatNumbers }
              : {}),
          };
          return Array.isArray(upd.members) && upd.members.length > 0
            ? merged
            : syncGuestMemberSeatNumbers(merged, nextTableId, nextSeat, nextPlusOnes);
        }
        return guest;
      });
      const strippedTables = state.tables.map((t) => ({ ...t, invitationCodes: [] }));

      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(strippedTables, nextGuests)),
      };
    }

    case 'REVERT_BATCH_ASSIGN': {
      const { previousAssignments, popUndo, restoreUndoSnapshot } = action.payload;
      const prevMap = new Map<string, GuestSeatSnapshot>(
        previousAssignments.map((p) => [p.invitationCodeId, p])
      );

      const nextGuests = state.guests.map((guest) => {
        const prev = prevMap.get(guest.id);
        if (prev) {
          const nextPlusOnes = prev.plusOneSeatNumbers ?? [];
          if (
            Array.isArray(prev.memberAssignments) &&
            prev.memberAssignments.length > 0 &&
            Array.isArray(guest.members) &&
            guest.members.length > 0
          ) {
            const overrideById = new Map(prev.memberAssignments.map((ma) => [ma.memberId, ma]));
            const nextMembers = guest.members.map((m) => {
              const ov = m.id ? overrideById.get(m.id) : undefined;
              return ov ? { ...m, tableId: ov.tableId, seatNumber: ov.seatNumber } : m;
            });
            return {
              ...guest,
              tableId: prev.tableId,
              seatNumber: prev.seatNumber,
              plusOneSeatNumbers: nextPlusOnes,
              members: nextMembers,
            };
          }
          const reverted: InvitationCodeDTO = {
            ...guest,
            tableId: prev.tableId,
            seatNumber: prev.seatNumber,
            plusOneSeatNumbers: nextPlusOnes,
          };
          return syncGuestMemberSeatNumbers(reverted, prev.tableId, prev.seatNumber, nextPlusOnes);
        }
        return guest;
      });

      let nextUndoStack = state.undoStack || [];
      if (popUndo && nextUndoStack.length > 0) {
        nextUndoStack = nextUndoStack.slice(0, -1);
      }
      if (restoreUndoSnapshot) {
        nextUndoStack = [...nextUndoStack, restoreUndoSnapshot];
      }
      const strippedTables = state.tables.map((t) => ({ ...t, invitationCodes: [] }));

      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(strippedTables, nextGuests)),
        undoStack: nextUndoStack,
      };
    }

    case 'APPLY_UNDO_OPTIMISTIC': {
      const currentStack = state.undoStack || [];
      if (currentStack.length === 0) {
        return state;
      }

      const snapshot = currentStack[currentStack.length - 1];
      const nextUndoStack = currentStack.slice(0, -1);
      const restoreMap = new Map<string, GuestSeatSnapshot>(
        snapshot.assignments.map((a) => [a.invitationCodeId, a])
      );

      // Track restored seats per table so any non-restored occupant on that seat gets displaced cleanly
      const claimedSeatsByTable = collectClaimedSeatsByTable(snapshot.assignments);

      const nextGuests = state.guests.map((guest) => {
        const restored = restoreMap.get(guest.id);
        if (restored) {
          if (
            Array.isArray(restored.memberAssignments) &&
            restored.memberAssignments.length > 0 &&
            Array.isArray(guest.members) &&
            guest.members.length > 0
          ) {
            const snapMap = new Map(
              restored.memberAssignments.map((ma) => [ma.memberId, ma])
            );
            const nextMembers = guest.members.map((m) => {
              const snap = m.id ? snapMap.get(m.id) : undefined;
              return snap ? { ...m, tableId: snap.tableId, seatNumber: snap.seatNumber } : m;
            });
            const synced = computeSyncedGuestLegacyFields(guest, nextMembers);
            return {
              ...guest,
              tableId: synced.tableId,
              seatNumber: synced.seatNumber,
              plusOneSeatNumbers: synced.plusOneSeatNumbers,
              members: nextMembers,
            };
          }
          const nextPlusOnes = restored.tableId ? (restored.plusOneSeatNumbers ?? []) : [];
          const nextGuest: InvitationCodeDTO = {
            ...guest,
            tableId: restored.tableId,
            seatNumber: restored.seatNumber,
            plusOneSeatNumbers: nextPlusOnes,
          };
          return syncGuestMemberSeatNumbers(
            nextGuest,
            restored.tableId,
            restored.seatNumber,
            nextPlusOnes
          );
        }
        if (guestHasExplicitMemberTables(guest) && Array.isArray(guest.members)) {
          let anyMemberCollides = false;
          const nextMembers = guest.members.map((m) => {
            const claimed = m.tableId ? claimedSeatsByTable.get(m.tableId) : undefined;
            if (claimed && typeof m.seatNumber === 'number' && claimed.has(m.seatNumber)) {
              anyMemberCollides = true;
              return { ...m, seatNumber: null };
            }
            return m;
          });
          if (anyMemberCollides) {
            const synced = computeSyncedGuestLegacyFields(guest, nextMembers);
            return {
              ...guest,
              tableId: synced.tableId,
              seatNumber: synced.seatNumber,
              plusOneSeatNumbers: synced.plusOneSeatNumbers,
              members: nextMembers,
            };
          }
          return guest;
        }
        if (guest.tableId) {
          const claimed = claimedSeatsByTable.get(guest.tableId);
          if (claimed) {
            const primaryCollides =
              typeof guest.seatNumber === 'number' && claimed.has(guest.seatNumber);
            const prevPlusOnes = Array.isArray(guest.plusOneSeatNumbers)
              ? guest.plusOneSeatNumbers
              : [];
            const plusOneCollides = prevPlusOnes.some((ps) => claimed.has(ps));
            const memberCollides =
              Array.isArray(guest.members) &&
              guest.members.some(
                (m) => typeof m.seatNumber === 'number' && claimed.has(m.seatNumber)
              );
            if (primaryCollides || plusOneCollides || memberCollides) {
              const nextPrimary = primaryCollides ? null : (guest.seatNumber ?? null);
              const nextPlusOnes = plusOneCollides
                ? prevPlusOnes.filter((ps) => !claimed.has(ps))
                : prevPlusOnes;
              const displaced: InvitationCodeDTO = {
                ...guest,
                seatNumber: nextPrimary,
                ...(plusOneCollides ? { plusOneSeatNumbers: nextPlusOnes } : {}),
              };
              return syncGuestMemberSeatNumbers(displaced, guest.tableId, nextPrimary, nextPlusOnes);
            }
          }
        }
        return guest;
      });
      const strippedTables = state.tables.map((t) => ({ ...t, invitationCodes: [] }));

      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(strippedTables, nextGuests)),
        undoStack: nextUndoStack,
      };
    }

    case 'CREATE_TABLE': {
      const newTable = { ...action.payload, invitationCodes: action.payload.invitationCodes || [] };
      const strippedExisting = state.tables.map((t) => ({ ...t, invitationCodes: [] }));
      const nextTables = reconcileSyncedTables(
        state.tables,
        syncTablesWithGuests([...strippedExisting, newTable], state.guests)
      );
      return {
        ...state,
        tables: nextTables,
      };
    }

    case 'UPDATE_TABLE': {
      const updatedTable = action.payload;
      const nextTablesList = state.tables.map((t) =>
        t.id === updatedTable.id ? { ...t, ...updatedTable, invitationCodes: [] } : { ...t, invitationCodes: [] }
      );
      const mergedTarget = nextTablesList.find((t) => t.id === updatedTable.id);

      if (mergedTarget && isLandmarkTable(mergedTarget)) {
        const nextGuests = unseatGuestsAtTable(state.guests, mergedTarget.id);
        return {
          ...state,
          guests: nextGuests,
          tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(nextTablesList, nextGuests)),
          undoStack: pruneUndoStackForTable(state.undoStack, mergedTarget.id),
        };
      }

      const serverGuestMap = new Map<string, InvitationCodeDTO>();
      if (Array.isArray(updatedTable.invitationCodes)) {
        for (const ic of updatedTable.invitationCodes) {
          if (ic?.id) {
            serverGuestMap.set(ic.id, ic);
          }
        }
      }

      let nextGuests = state.guests.map((g) => {
        if (guestHasMemberAtTable(g, updatedTable.id) && serverGuestMap.has(g.id)) {
          const ic = serverGuestMap.get(g.id)!;
          const nextMembers = Array.isArray(ic.members) ? ic.members : g.members;
          const hasExplicitMemberTables =
            Array.isArray(nextMembers) &&
            nextMembers.some((m) => typeof m.tableId === 'string' && m.tableId.length > 0);
          if (hasExplicitMemberTables && Array.isArray(nextMembers)) {
            const synced = computeSyncedGuestLegacyFields(g, nextMembers);
            return {
              ...g,
              tableId: synced.tableId,
              seatNumber: synced.seatNumber,
              plusOneSeatNumbers: synced.plusOneSeatNumbers,
              members: nextMembers,
            };
          }
          const nextSeat = ic.seatNumber !== undefined ? (ic.seatNumber ?? null) : g.seatNumber;
          const nextPlusOnes = Array.isArray(ic.plusOneSeatNumbers)
            ? ic.plusOneSeatNumbers
            : g.plusOneSeatNumbers;
          const updated: InvitationCodeDTO = {
            ...g,
            seatNumber: nextSeat,
            ...(Array.isArray(ic.plusOneSeatNumbers)
              ? { plusOneSeatNumbers: ic.plusOneSeatNumbers }
              : {}),
            ...(Array.isArray(ic.members) ? { members: ic.members } : {}),
          };
          return syncGuestMemberSeatNumbers(updated, updatedTable.id, nextSeat, nextPlusOnes);
        }
        return g;
      });

      if (mergedTarget) {
        const tableGuests = nextGuests
          .filter((g) => guestHasMemberAtTable(g, mergedTarget.id))
          .sort((a, b) => (a.seatNumber ?? 999) - (b.seatNumber ?? 999));

        const needsRepack = tableGuests.some((g) => {
          if (guestHasExplicitMemberTables(g) && Array.isArray(g.members)) {
            const attending = getAttendingHouseholdMembersForSeating(g);
            return attending.some(
              (m) =>
                m.tableId === mergedTarget.id &&
                typeof m.seatNumber === 'number' &&
                m.seatNumber > mergedTarget.capacity
            );
          }
          const partySize = getGuestPartySize(g);
          if (typeof g.seatNumber === 'number') {
            if (g.seatNumber > mergedTarget.capacity || g.seatNumber + partySize - 1 > mergedTarget.capacity) {
              return true;
            }
          }
          if (
            Array.isArray(g.plusOneSeatNumbers) &&
            g.plusOneSeatNumbers.some((s) => typeof s === 'number' && s > mergedTarget.capacity)
          ) {
            return true;
          }
          return false;
        });

        if (needsRepack && tableGuests.length > 0) {
          const detailed = resolveDetailedSeatAssignments(
            tableGuests,
            mergedTarget.capacity,
            mergedTarget.id
          );
          const repacked = repackTableSeatNumbers(
            tableGuests,
            mergedTarget.capacity,
            mergedTarget.id
          );
          const assignedSeatByMemberId = new Map<string, number>();
          detailed.forEach((entry, seatNum) => {
            if (entry.memberId) {
              assignedSeatByMemberId.set(entry.memberId, seatNum);
            }
          });

          nextGuests = nextGuests.map((g) => {
            if (!guestHasMemberAtTable(g, mergedTarget.id)) {
              return g;
            }
            if (guestHasExplicitMemberTables(g) && Array.isArray(g.members)) {
              let anyChanged = false;
              const nextMembers = g.members.map((m) => {
                if (m.tableId !== mergedTarget.id || !m.id) {
                  return m;
                }
                const nextSeat = assignedSeatByMemberId.get(m.id);
                if (
                  typeof nextSeat === 'number' &&
                  nextSeat <= mergedTarget.capacity &&
                  m.seatNumber !== nextSeat
                ) {
                  anyChanged = true;
                  return { ...m, seatNumber: nextSeat };
                }
                return m;
              });
              if (!anyChanged) {
                return g;
              }
              const synced = computeSyncedGuestLegacyFields(g, nextMembers);
              return {
                ...g,
                tableId: synced.tableId,
                seatNumber: synced.seatNumber,
                plusOneSeatNumbers: synced.plusOneSeatNumbers,
                members: nextMembers,
              };
            }
            if (repacked.has(g.id)) {
              const clampedSeat = repacked.get(g.id)!;
              if (clampedSeat <= mergedTarget.capacity) {
                const prevPlusOnes = Array.isArray(g.plusOneSeatNumbers)
                  ? g.plusOneSeatNumbers
                  : [];
                const clampedPlusOnes = prevPlusOnes.filter(
                  (s) => typeof s === 'number' && s >= 1 && s <= mergedTarget.capacity && s !== clampedSeat
                );
                const updated: InvitationCodeDTO = {
                  ...g,
                  seatNumber: clampedSeat,
                  ...(Array.isArray(g.plusOneSeatNumbers)
                    ? { plusOneSeatNumbers: clampedPlusOnes }
                    : {}),
                };
                return syncGuestMemberSeatNumbers(
                  updated,
                  mergedTarget.id,
                  clampedSeat,
                  clampedPlusOnes
                );
              }
            }
            return g;
          });
        }
      }

      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(nextTablesList, nextGuests)),
      };
    }

    case 'UPDATE_TABLE_POSITION': {
      const { tableId, x, y } = action.payload;
      const nextTables = state.tables.map((t) => (t.id === tableId ? { ...t, x, y } : t));
      return {
        ...state,
        tables: nextTables,
      };
    }

    case 'REVERT_TABLE_POSITION': {
      const { tableId, x, y } = action.payload;
      const nextTables = state.tables.map((t) => (t.id === tableId ? { ...t, x, y } : t));
      return {
        ...state,
        tables: nextTables,
      };
    }

    case 'UPDATE_TABLE_ROTATION': {
      const { tableId, rotation } = action.payload;
      const nextTables = state.tables.map((t) => (t.id === tableId ? { ...t, rotation } : t));
      return {
        ...state,
        tables: nextTables,
      };
    }

    case 'REVERT_TABLE_ROTATION': {
      const { tableId, rotation } = action.payload;
      const nextTables = state.tables.map((t) => (t.id === tableId ? { ...t, rotation } : t));
      return {
        ...state,
        tables: nextTables,
      };
    }

    case 'DELETE_TABLE': {
      const { tableId } = action.payload;
      const nextGuests = unseatGuestsAtTable(state.guests, tableId);
      const nextTables = state.tables
        .filter((t) => t.id !== tableId)
        .map((t) => ({ ...t, invitationCodes: [] }));
      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(nextTables, nextGuests)),
        undoStack: pruneUndoStackForTable(state.undoStack, tableId),
      };
    }

    case 'REVERT_DELETE_TABLE': {
      const { table, affectedGuests, previousUndoStack } = action.payload;
      const affectedMap = new Map(affectedGuests.map((g) => [g.id, g]));
      const nextGuests = state.guests.map((g) => {
        const prev = affectedMap.get(g.id);
        if (prev) {
          if (
            Array.isArray(prev.memberAssignments) &&
            prev.memberAssignments.length > 0 &&
            Array.isArray(g.members) &&
            g.members.length > 0
          ) {
            const overrideById = new Map(prev.memberAssignments.map((ma) => [ma.memberId, ma]));
            const nextMembers = g.members.map((m) => {
              const ov = m.id ? overrideById.get(m.id) : undefined;
              return ov ? { ...m, tableId: ov.tableId, seatNumber: ov.seatNumber } : m;
            });
            return {
              ...g,
              tableId: prev.tableId ?? null,
              seatNumber: prev.seatNumber ?? null,
              ...(prev.plusOneSeatNumbers !== undefined
                ? { plusOneSeatNumbers: prev.plusOneSeatNumbers }
                : {}),
              members: nextMembers,
            };
          }
          const restored: InvitationCodeDTO = {
            ...g,
            tableId: prev.tableId,
            seatNumber: prev.seatNumber,
            ...(prev.plusOneSeatNumbers !== undefined
              ? { plusOneSeatNumbers: prev.plusOneSeatNumbers }
              : {}),
          };
          return syncGuestMemberSeatNumbers(
            restored,
            prev.tableId ?? null,
            prev.seatNumber ?? null,
            prev.plusOneSeatNumbers
          );
        }
        return g;
      });
      const restoredTables = [
        ...state.tables.map((t) => ({ ...t, invitationCodes: [] })),
        { ...table, invitationCodes: [] },
      ];
      return {
        ...state,
        guests: nextGuests,
        tables: reconcileSyncedTables(state.tables, syncTablesWithGuests(restoredTables, nextGuests)),
        undoStack: previousUndoStack !== undefined ? previousUndoStack : state.undoStack,
      };
    }

    default:
      return state;
  }
}

export interface UseSeatingStateOptions {
  autoFetch?: boolean;
}

export interface UseSeatingStateReturn {
  tables: SeatingTableDTO[];
  allGuests: InvitationCodeDTO[];
  unassignedGuests: InvitationCodeDTO[];
  hiddenSampleTableCount: number;
  hiddenSampleGuestCount: number;
  isLoading: boolean;
  errorMsg: string | null;
  assignGuestToTable: (
    guestId: string,
    tableId: string | null,
    seatNumber?: number | null,
    options?: AssignSeatOptions
  ) => Promise<boolean>;
  assignGuestsToTable: (
    guestIds: string[],
    tableId: string | null,
    snapshotLabel?: string
  ) => Promise<boolean>;
  clearTableSeats: (tableId: string) => Promise<boolean>;
  undoLastBatchAction: () => Promise<boolean>;
  canUndo: boolean;
  undoLabel: string | null;
  unassignGuest: (guestId: string, options?: AssignSeatOptions) => Promise<boolean>;
  applyAutoAssignResult: (payload: {
    assignedGuests: Array<{
      id: string;
      tableId?: string | null;
      seatNumber?: number | null;
      plusOneSeatNumbers?: number[];
      [key: string]: any;
    }>;
    assignedCount?: number;
    unassignedCount?: number;
  }) => void;
  saveTable: (tableData: Partial<SeatingTableDTO>) => Promise<boolean>;
  deleteTable: (tableId: string) => Promise<boolean>;
  updateTablePosition: (tableId: string, x: number, y: number) => Promise<boolean>;
  updateTableRotation: (tableId: string, rotation: number) => Promise<boolean>;
}

export function useSeatingState(options: UseSeatingStateOptions = {}): UseSeatingStateReturn {
  const { autoFetch = true } = options;
  const [state, dispatch] = useReducer(seatingReducer, initialSeatingState);
  const queryClient = useContext(QueryClientContext);
  const toast = useOptionalToast();
  const stateRef = useRef(state);
  const toastRef = useRef(toast);
  useLayoutEffect(() => {
    stateRef.current = state;
    toastRef.current = toast;
  });

  // Derived synchronous unassigned guests collection (excludes declined RSVPs and address-collection rows;
  // includes partially seated households that still have unseated attending members)
  const unassignedGuests = useMemo(() => {
    return state.guests.filter((g) => {
      if (!isGuestEligibleForSeating(g)) return false;
      if (!g.tableId) return true;
      const progress = getHouseholdSeatingProgress(g);
      return progress.unseatedCount > 0;
    });
  }, [state.guests]);

  // Fetch all pages of tables and invitation codes, merging tables[].invitationCodes
  const fetchData = useCallback(async () => {
    dispatch({ type: 'SET_LOADING', payload: true });
    dispatch({ type: 'SET_ERROR', payload: null });
    try {
      const [tablesRes, guestsRes] = await Promise.all([
        fetch(withBasePath('/api/admin/seating-tables')),
        fetch(withBasePath('/api/admin/invitation-codes/catalog?limit=1000')),
      ]);

      if (!tablesRes.ok || !guestsRes.ok) {
        throw new Error('Failed to load seating chart data.');
      }

      const tablesData = await tablesRes.json();
      const guestsData = await guestsRes.json();

      let allTables = extractArrayPayload<SeatingTableDTO>(tablesData);
      let allGuests = extractArrayPayload<InvitationCodeDTO>(guestsData);

      const tablesPageInfo = detectRemainingPageCount(tablesRes, tablesData, allTables.length);
      const guestsPageInfo = detectRemainingPageCount(guestsRes, guestsData, allGuests.length);

      if (tablesPageInfo.needsPagination || guestsPageInfo.needsPagination) {
        const rawCatalogLimitHeader =
          guestsRes.headers && typeof guestsRes.headers.get === 'function'
            ? Number(guestsRes.headers.get('X-Limit'))
            : NaN;
        const catalogLimit =
          Number.isInteger(rawCatalogLimitHeader) && rawCatalogLimitHeader > 0
            ? rawCatalogLimitHeader
            : extractNumericMeta(guestsData, 'limit') ?? (allGuests.length || 1000);

        const [fullTables, fullGuests] = await Promise.all([
          tablesPageInfo.needsPagination
            ? fetchRemainingPages<SeatingTableDTO>(
              '/api/admin/seating-tables',
              allTables,
              tablesPageInfo.totalCount
            )
            : Promise.resolve(allTables),
          guestsPageInfo.needsPagination
            ? fetchRemainingCatalogPages<InvitationCodeDTO>(
              '/api/admin/invitation-codes/catalog',
              allGuests,
              guestsPageInfo.totalCount,
              catalogLimit
            )
            : Promise.resolve(allGuests),
        ]);
        allTables = fullTables;
        allGuests = fullGuests;
      }

      dispatch({
        type: 'INIT_DATA',
        payload: {
          tables: allTables,
          guests: allGuests,
        },
      });
    } catch (err: any) {
      dispatch({
        type: 'SET_ERROR',
        payload: err.message || 'An error occurred while loading data.',
      });
    }
  }, []);

  useEffect(() => {
    if (!autoFetch) {
      return;
    }
    void fetchData();
    const unsubscribe = subscribeToAdminCacheSync(
      queryClient,
      ['seating', 'sample-data'],
      [ADMIN_SEATING_QUERY_KEY, ['admin-invitation-codes']],
      () => {
        void fetchData();
      }
    );
    return unsubscribe;
  }, [autoFetch, fetchData, queryClient]);

  // Synchronously processes auto-assignment results into both table and guest collections
  const applyAutoAssignResult = useCallback(
    (payload: {
      assignedGuests: Array<{
        id: string;
        tableId?: string | null;
        seatNumber?: number | null;
        plusOneSeatNumbers?: number[];
        [key: string]: any;
      }>;
      assignedCount?: number;
      unassignedCount?: number;
    }) => {
      dispatch({
        type: 'APPLY_AUTO_ASSIGN',
        payload: {
          assignedGuests: payload.assignedGuests || [],
        },
      });
    },
    []
  );

  // Seat assignment with party headcount validation, landmark guards, attendee moves/swaps, undo tracking, and granular rollback
  const assignGuestToTable = useCallback(
    async (
      guestId: string,
      tableId: string | null,
      seatNumber?: number | null,
      options?: AssignSeatOptions
    ): Promise<boolean> => {
      const targetTableId = tableId || null;
      const targetSeatNumber = targetTableId ? (seatNumber ?? null) : null;

      const currentState = stateRef.current;
      const currentGuest = currentState.guests.find((g) => g.id === guestId);
      if (!currentGuest) {
        return false;
      }

      const incomingHeadcount = getGuestPartySize(currentGuest);
      const plusOneCount = Math.max(0, incomingHeadcount - 1);

      let optimisticTableId: string | null = targetTableId;
      let optimisticPrimarySeat: number | null = targetSeatNumber;
      let optimisticPlusOneSeats: number[] | undefined = targetTableId ? undefined : [];
      let optimisticMembers: InvitationCodeDTO['members'] | undefined;
      let optimisticPeerUpdate: {
        guestId: string;
        tableId: string | null;
        seatNumber: number | null;
        plusOneSeatNumbers?: number[];
        members?: InvitationCodeDTO['members'];
      } | null = null;
      let displacedGuest: {
        guestId: string;
        tableId?: string | null;
        seatNumber?: number | null;
        plusOneSeatNumbers?: number[];
        members?: InvitationCodeDTO['members'];
      } | null = null;

      const isAttendeeScoped =
        options?.scope === 'attendee' ||
        Boolean(options?.memberId) ||
        (typeof options?.companionIndex === 'number' && options.companionIndex >= 0);
      const requestedSwapSeat =
        typeof options?.swapWithSeatNumber === 'number' && options.swapWithSeatNumber >= 1
          ? options.swapWithSeatNumber
          : null;

      const hasRelationalTargetMembers =
        Array.isArray(currentGuest.members) && currentGuest.members.length > 0;

      const normalizeGuestMembersForEdit = (guestObj: InvitationCodeDTO) => {
        const rawList = Array.isArray(guestObj.members) ? guestObj.members : [];
        const attList = getAttendingHouseholdMembersForSeating(guestObj);
        const hasExplicit = attList.some(
          (m) => typeof m.tableId === 'string' && m.tableId.length > 0
        );
        const attIdSet = new Set(attList.map((m) => m.id).filter(Boolean));
        return rawList.map((m) => ({
          ...m,
          tableId: hasExplicit
            ? (m.tableId ?? null)
            : attIdSet.has(m.id)
              ? (guestObj.tableId ?? null)
              : null,
        }));
      };

      // Handle attendee-scoped single-member unassign optimistically
      if (!targetTableId && isAttendeeScoped && hasRelationalTargetMembers) {
        const normalizedMembers = normalizeGuestMembersForEdit(currentGuest);
        const attending = getAttendingHouseholdMembersForSeating({
          ...currentGuest,
          members: normalizedMembers,
        });
        const targetMember =
          (options?.memberId
            ? attending.find((m) => m.id === options.memberId)
            : undefined) ||
          (typeof options?.companionIndex === 'number'
            ? attending[options.companionIndex === -1 ? 0 : options.companionIndex + 1]
            : undefined) ||
          attending[0];
        if (targetMember?.id) {
          const nextMembers = normalizedMembers.map((m) =>
            m.id === targetMember.id ? { ...m, tableId: null, seatNumber: null } : m
          );
          const synced = computeSyncedGuestLegacyFields(currentGuest, nextMembers);
          optimisticTableId = synced.tableId;
          optimisticPrimarySeat = synced.seatNumber;
          optimisticPlusOneSeats = synced.plusOneSeatNumbers;
          optimisticMembers = nextMembers;
        }
      }

      // Landmark & table capacity validation prior to optimistic dispatch using party headcounts
      if (targetTableId) {
        const targetTable = currentState.tables.find((t) => t.id === targetTableId);
        if (targetTable) {
          if (isLandmarkTable(targetTable)) {
            toastRef.current?.addToast(
              `Cannot assign guests to landmark "${targetTable.name}".`,
              'error'
            );
            return false;
          }

          if ((isAttendeeScoped || requestedSwapSeat !== null) && hasRelationalTargetMembers) {
            const normalizedMembers = normalizeGuestMembersForEdit(currentGuest);
            const attending = getAttendingHouseholdMembersForSeating({
              ...currentGuest,
              members: normalizedMembers,
            });
            const targetMember =
              (options?.memberId
                ? attending.find((m) => m.id === options.memberId)
                : undefined) ||
              (typeof options?.companionIndex === 'number'
                ? attending[options.companionIndex === -1 ? 0 : options.companionIndex + 1]
                : undefined) ||
              attending[0];

            if (targetMember?.id) {
              const sourceTableId = targetMember.tableId ?? null;
              const resolvedTargetMap = resolveDetailedSeatAssignments(
                targetTable.invitationCodes || [],
                targetTable.capacity,
                targetTableId
              );
              let destSeat = requestedSwapSeat ?? targetSeatNumber;
              if (destSeat === null) {
                for (let s = 1; s <= targetTable.capacity; s++) {
                  if (!resolvedTargetMap.has(s)) {
                    destSeat = s;
                    break;
                  }
                }
              }
              const destEntry = destSeat !== null ? resolvedTargetMap.get(destSeat) : undefined;
              const isSourceAtTarget = sourceTableId === targetTableId;
              const isSwapWithOther = Boolean(
                destEntry &&
                  !(destEntry.guest.id === guestId && destEntry.memberId === targetMember.id)
              );

              if (
                destSeat === null ||
                (!isSourceAtTarget && !isSwapWithOther && resolvedTargetMap.size + 1 > targetTable.capacity)
              ) {
                toastRef.current?.addToast(
                  `Table "${targetTable.name}" has reached its maximum capacity of ${targetTable.capacity}.`,
                  'error'
                );
                return false;
              }

              // Find source seat number for swaps
              let sourceSeatNum: number | null = targetMember.seatNumber ?? null;
              if (sourceTableId) {
                const sourceTable = currentState.tables.find((t) => t.id === sourceTableId);
                if (sourceTable) {
                  const resolvedSource = resolveDetailedSeatAssignments(
                    sourceTable.invitationCodes || [],
                    sourceTable.capacity,
                    sourceTableId
                  );
                  const found = Array.from(resolvedSource.values()).find(
                    (e) => e.guest.id === guestId && e.memberId === targetMember.id
                  );
                  if (found) sourceSeatNum = found.seatNumber;
                }
              }

              if (destEntry && destEntry.guest.id === guestId) {
                const nextMembers = normalizedMembers.map((m) => {
                  if (m.id === targetMember.id) {
                    return { ...m, tableId: targetTableId, seatNumber: destSeat };
                  }
                  if (destEntry.memberId && m.id === destEntry.memberId) {
                    return { ...m, tableId: sourceTableId, seatNumber: sourceSeatNum };
                  }
                  return m;
                });
                const synced = computeSyncedGuestLegacyFields(currentGuest, nextMembers);
                optimisticTableId = synced.tableId;
                optimisticPrimarySeat = synced.seatNumber;
                optimisticPlusOneSeats = synced.plusOneSeatNumbers;
                optimisticMembers = nextMembers;
              } else if (destEntry && destEntry.guest.id !== guestId) {
                const peer = currentState.guests.find((g) => g.id === destEntry.guest.id);
                const nextSourceMembers = normalizedMembers.map((m) =>
                  m.id === targetMember.id
                    ? { ...m, tableId: targetTableId, seatNumber: destSeat }
                    : m
                );
                const syncedSource = computeSyncedGuestLegacyFields(currentGuest, nextSourceMembers);
                optimisticTableId = syncedSource.tableId;
                optimisticPrimarySeat = syncedSource.seatNumber;
                optimisticPlusOneSeats = syncedSource.plusOneSeatNumbers;
                optimisticMembers = nextSourceMembers;

                if (peer) {
                  const normPeerMembers = normalizeGuestMembersForEdit(peer);
                  const peerMemberId = destEntry.memberId;
                  const nextPeerMembers =
                    normPeerMembers.length > 0 && peerMemberId
                      ? normPeerMembers.map((m) =>
                        m.id === peerMemberId
                          ? { ...m, tableId: sourceTableId, seatNumber: sourceSeatNum }
                          : m
                      )
                      : normPeerMembers;
                  const syncedPeer =
                    nextPeerMembers.length > 0
                      ? computeSyncedGuestLegacyFields(peer, nextPeerMembers)
                      : {
                        tableId: sourceTableId,
                        seatNumber: sourceSeatNum,
                        plusOneSeatNumbers: peer.plusOneSeatNumbers ?? [],
                      };
                  optimisticPeerUpdate = {
                    guestId: peer.id,
                    tableId: syncedPeer.tableId,
                    seatNumber: syncedPeer.seatNumber,
                    plusOneSeatNumbers: syncedPeer.plusOneSeatNumbers,
                    ...(nextPeerMembers.length > 0 ? { members: nextPeerMembers } : {}),
                  };
                  displacedGuest = {
                    guestId: peer.id,
                    tableId: peer.tableId,
                    seatNumber: peer.seatNumber,
                    plusOneSeatNumbers: peer.plusOneSeatNumbers,
                    ...(peer.members ? { members: peer.members } : {}),
                  };
                }
              } else {
                const nextMembers = normalizedMembers.map((m) =>
                  m.id === targetMember.id
                    ? { ...m, tableId: targetTableId, seatNumber: destSeat }
                    : m
                );
                const synced = computeSyncedGuestLegacyFields(currentGuest, nextMembers);
                optimisticTableId = synced.tableId;
                optimisticPrimarySeat = synced.seatNumber;
                optimisticPlusOneSeats = synced.plusOneSeatNumbers;
                optimisticMembers = nextMembers;
              }
            }
          } else {
            const otherGuests = (targetTable.invitationCodes || []).filter((g) => g.id !== guestId);
            const existingHeadcount = getGuestsHeadcount(otherGuests, targetTableId);
            if (existingHeadcount + incomingHeadcount > targetTable.capacity) {
              toastRef.current?.addToast(
                `Table "${targetTable.name}" has reached its maximum capacity of ${targetTable.capacity}.`,
                'error'
              );
              return false;
            }

            if ((isAttendeeScoped || requestedSwapSeat !== null) && currentGuest.tableId === targetTableId) {
              const destSeat = requestedSwapSeat ?? targetSeatNumber;
              if (typeof destSeat === 'number' && destSeat >= 1 && destSeat <= targetTable.capacity) {
                const tableOccupants = targetTable.invitationCodes || [];
                const resolvedMap = resolveDetailedSeatAssignments(
                  tableOccupants,
                  targetTable.capacity,
                  targetTableId
                );
                const resolvedEntries = Array.from(resolvedMap.values());
                const sourceEntry =
                  (options?.memberId
                    ? resolvedEntries.find(
                      (e) => e.guest.id === guestId && e.memberId === options.memberId
                    )
                    : undefined) ||
                  (typeof options?.companionIndex === 'number'
                    ? resolvedEntries.find(
                      (e) =>
                        e.guest.id === guestId &&
                        (options.companionIndex === -1
                          ? !e.isCompanion
                          : e.companionIndex === options.companionIndex)
                    )
                    : undefined) ||
                  resolvedEntries.find((e) => e.guest.id === guestId && !e.isCompanion);

                if (sourceEntry) {
                  const buildSlots = (gid: string, size: number) => {
                    const slots = new Array<number>(size).fill(0);
                    for (const e of resolvedEntries) {
                      if (e.guest.id !== gid) continue;
                      const idx = e.isCompanion ? e.companionIndex + 1 : 0;
                      if (idx >= 0 && idx < size) slots[idx] = e.seatNumber;
                    }
                    return slots;
                  };
                  const sourceSlots = buildSlots(guestId, incomingHeadcount);
                  const sourceSlotIdx = sourceEntry.isCompanion ? sourceEntry.companionIndex + 1 : 0;
                  const destEntry = resolvedMap.get(destSeat);

                  if (destEntry && destEntry.guest.id === guestId) {
                    const destSlotIdx = destEntry.isCompanion ? destEntry.companionIndex + 1 : 0;
                    const nextSlots = [...sourceSlots];
                    const tmp = nextSlots[sourceSlotIdx];
                    nextSlots[sourceSlotIdx] = nextSlots[destSlotIdx];
                    nextSlots[destSlotIdx] = tmp;
                    optimisticPrimarySeat = nextSlots[0] || null;
                    optimisticPlusOneSeats = nextSlots.slice(1).filter((s) => s >= 1);
                  } else if (destEntry && destEntry.guest.id !== guestId) {
                    const peer = currentState.guests.find((g) => g.id === destEntry.guest.id);
                    if (peer) {
                      const peerSize = getGuestPartySize(peer);
                      const peerSlots = buildSlots(peer.id, peerSize);
                      const peerSlotIdx = destEntry.isCompanion ? destEntry.companionIndex + 1 : 0;

                      const nextSourceSlots = [...sourceSlots];
                      nextSourceSlots[sourceSlotIdx] = destEntry.seatNumber;
                      optimisticPrimarySeat = nextSourceSlots[0] || null;
                      optimisticPlusOneSeats = nextSourceSlots.slice(1).filter((s) => s >= 1);

                      const nextPeerSlots = [...peerSlots];
                      nextPeerSlots[peerSlotIdx] = sourceEntry.seatNumber;
                      optimisticPeerUpdate = {
                        guestId: peer.id,
                        tableId: targetTableId,
                        seatNumber: nextPeerSlots[0] || null,
                        plusOneSeatNumbers: nextPeerSlots.slice(1).filter((s) => s >= 1),
                      };
                      displacedGuest = {
                        guestId: peer.id,
                        tableId: peer.tableId,
                        seatNumber: peer.seatNumber,
                        plusOneSeatNumbers: peer.plusOneSeatNumbers,
                      };
                    }
                  } else {
                    const nextSlots = [...sourceSlots];
                    nextSlots[sourceSlotIdx] = destSeat;
                    optimisticPrimarySeat = nextSlots[0] || null;
                    optimisticPlusOneSeats = nextSlots.slice(1).filter((s) => s >= 1);
                  }
                }
              }
            } else if (plusOneCount > 0) {
              const effectiveOthers = targetSeatNumber
                ? otherGuests.map((g) => {
                  const primaryCollides = g.seatNumber === targetSeatNumber;
                  const prevPlus = Array.isArray(g.plusOneSeatNumbers) ? g.plusOneSeatNumbers : [];
                  const plusCollides = prevPlus.includes(targetSeatNumber);
                  if (!primaryCollides && !plusCollides) return g;
                  const nextPrimary = primaryCollides ? null : (g.seatNumber ?? null);
                  const nextPlus = plusCollides
                    ? prevPlus.filter((s) => s !== targetSeatNumber)
                    : prevPlus;
                  return syncGuestMemberSeatNumbers(
                    { ...g, seatNumber: nextPrimary, plusOneSeatNumbers: nextPlus },
                    targetTableId,
                    nextPrimary,
                    nextPlus
                  );
                })
                : otherGuests;
              const resolved = resolveDetailedSeatAssignments(
                effectiveOthers,
                targetTable.capacity,
                targetTableId
              );
              const usedSeats = new Set<number>();
              resolved.forEach((_entry, s) => {
                if (s >= 1 && s <= targetTable.capacity) {
                  usedSeats.add(s);
                }
              });

              if (
                typeof optimisticPrimarySeat === 'number' &&
                optimisticPrimarySeat >= 1 &&
                optimisticPrimarySeat <= targetTable.capacity &&
                !usedSeats.has(optimisticPrimarySeat)
              ) {
                usedSeats.add(optimisticPrimarySeat);
              } else {
                for (let s = 1; s <= targetTable.capacity; s++) {
                  if (!usedSeats.has(s)) {
                    usedSeats.add(s);
                    optimisticPrimarySeat = s;
                    break;
                  }
                }
              }

              optimisticPlusOneSeats = [];
              for (let i = 0; i < plusOneCount; i++) {
                for (let s = 1; s <= targetTable.capacity; s++) {
                  if (!usedSeats.has(s)) {
                    usedSeats.add(s);
                    optimisticPlusOneSeats.push(s);
                    break;
                  }
                }
              }
            }
          }
        }
      }

      // Snapshot granular previous state of affected entities only
      const previousGuestAssignment = {
        guestId: currentGuest.id,
        tableId: currentGuest.tableId,
        seatNumber: currentGuest.seatNumber,
        plusOneSeatNumbers: currentGuest.plusOneSeatNumbers,
        ...(currentGuest.members ? { members: currentGuest.members } : {}),
      };
      const isUnassign = !targetTableId && Boolean(currentGuest.tableId);
      const isFreshAssign = Boolean(targetTableId && !currentGuest.tableId);
      const isSeatMove = Boolean(
        targetTableId &&
          currentGuest.tableId &&
          (currentGuest.tableId !== targetTableId ||
            isAttendeeScoped ||
            requestedSwapSeat !== null ||
            (targetSeatNumber !== null && currentGuest.seatNumber !== targetSeatNumber))
      );
      const shouldPushUndo = isUnassign || isFreshAssign || isSeatMove;
      const snapshotLabel = isUnassign
        ? `Unassign ${currentGuest.guestName}`
        : isFreshAssign
          ? `Assign ${currentGuest.guestName}`
          : requestedSwapSeat !== null
            ? `Swap ${currentGuest.guestName}`
            : isSeatMove
              ? `Move ${currentGuest.guestName}`
              : undefined;

      if (!displacedGuest && !optimisticMembers && targetTableId && targetSeatNumber) {
        const existingOccupant = currentState.guests.find(
          (g) =>
            g.id !== guestId &&
            g.tableId === targetTableId &&
            (g.seatNumber === targetSeatNumber ||
              (Array.isArray(g.plusOneSeatNumbers) &&
                g.plusOneSeatNumbers.includes(targetSeatNumber)) ||
              (Array.isArray(g.members) &&
                g.members.some((m) => m.seatNumber === targetSeatNumber)))
        );
        if (existingOccupant) {
          displacedGuest = {
            guestId: existingOccupant.id,
            tableId: existingOccupant.tableId,
            seatNumber: existingOccupant.seatNumber,
            plusOneSeatNumbers: existingOccupant.plusOneSeatNumbers,
            ...(existingOccupant.members ? { members: existingOccupant.members } : {}),
          };
        }
      }

      // Optimistic update
      dispatch({
        type: 'ASSIGN_GUEST_OPTIMISTIC',
        payload: {
          guestId,
          tableId: optimisticTableId,
          seatNumber: optimisticPrimarySeat,
          ...(optimisticPlusOneSeats !== undefined
            ? { plusOneSeatNumbers: optimisticPlusOneSeats }
            : {}),
          ...(optimisticMembers !== undefined ? { members: optimisticMembers } : {}),
          ...(optimisticPeerUpdate ? { peerUpdate: optimisticPeerUpdate } : {}),
          pushUndo: shouldPushUndo,
          snapshotLabel,
        },
      });

      try {
        const requestBody: Record<string, unknown> = {
          invitationCodeId: guestId,
          tableId: targetTableId,
          seatNumber: targetSeatNumber,
          ...(options?.memberId ? { memberId: options.memberId } : {}),
          ...(typeof options?.companionIndex === 'number'
            ? { companionIndex: options.companionIndex }
            : {}),
          ...(options?.scope ? { scope: options.scope } : {}),
          ...(typeof options?.swapWithSeatNumber === 'number'
            ? { swapWithSeatNumber: options.swapWithSeatNumber }
            : {}),
        };
        const res = await fetch(withBasePath('/api/admin/seating/assign'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
        });

        if (!res.ok) {
          const errorData = await res.json().catch(() => ({}));
          if (errorData.error && res.status === 400) {
            throw new Error(errorData.error);
          }
          throw new Error('Failed to assign guest seat');
        }

        const rawJson = await res.json();
        const returnedGuest: InvitationCodeDTO = rawJson?.data ?? rawJson;
        if (returnedGuest && returnedGuest.id) {
          dispatch({
            type: 'CONFIRM_ASSIGN_GUEST',
            payload: returnedGuest,
          });
        }
        return true;
      } catch (err: unknown) {
        // Granular entity rollback: reverts only the affected guest and displaced seat occupant
        dispatch({
          type: 'REVERT_ASSIGN_GUEST',
          payload: {
            guestId: previousGuestAssignment.guestId,
            tableId: previousGuestAssignment.tableId,
            seatNumber: previousGuestAssignment.seatNumber,
            plusOneSeatNumbers: previousGuestAssignment.plusOneSeatNumbers,
            ...(previousGuestAssignment.members ? { members: previousGuestAssignment.members } : {}),
            displacedGuest,
            popUndo: shouldPushUndo,
          },
        });
        const message =
          err instanceof Error && err.message ? err.message : 'Error assigning guest seat';
        toastRef.current?.addToast(message, 'error');
        return false;
      }
    },
    []
  );

  const unassignGuest = useCallback(
    async (guestId: string, options?: AssignSeatOptions): Promise<boolean> => {
      return assignGuestToTable(guestId, null, null, options);
    },
    [assignGuestToTable]
  );

  // Atomic batch assignment for households and Clear Seats, with party headcount validation and undo snapshot
  const assignGuestsToTable = useCallback(
    async (
      guestIds: string[],
      tableId: string | null,
      snapshotLabel?: string,
      sourceTableId?: string
    ): Promise<boolean> => {
      const uniqueIds = Array.from(new Set((guestIds || []).filter(Boolean)));
      if (uniqueIds.length === 0) {
        return false;
      }

      const currentState = stateRef.current;
      const targetTableId = tableId || null;
      const batchIdSet = new Set(uniqueIds);
      const affectedGuests = currentState.guests.filter((g) => batchIdSet.has(g.id));
      if (affectedGuests.length === 0) {
        return false;
      }

      if (targetTableId) {
        const targetTable = currentState.tables.find((t) => t.id === targetTableId);
        if (targetTable) {
          if (isLandmarkTable(targetTable)) {
            toastRef.current?.addToast(
              `Cannot assign guests to landmark "${targetTable.name}".`,
              'error'
            );
            return false;
          }

          const existingOtherHeadcount = getGuestsHeadcount(
            currentState.guests.filter(
              (g) => !batchIdSet.has(g.id) && guestHasMemberAtTable(g, targetTableId)
            ),
            targetTableId
          );
          const incomingHeadcount = getGuestsHeadcount(affectedGuests);
          if (existingOtherHeadcount + incomingHeadcount > targetTable.capacity) {
            toastRef.current?.addToast(
              `Table "${targetTable.name}" has reached its maximum capacity of ${targetTable.capacity}.`,
              'error'
            );
            return false;
          }
        }
      }

      const previousAssignments: GuestSeatSnapshot[] = affectedGuests.map((g) => {
        const memberSnaps = captureMemberSnapshots(g);
        return {
          invitationCodeId: g.id,
          tableId: g.tableId ?? null,
          seatNumber: g.seatNumber ?? null,
          ...(Array.isArray(g.plusOneSeatNumbers) && g.plusOneSeatNumbers.length > 0
            ? { plusOneSeatNumbers: g.plusOneSeatNumbers }
            : {}),
          ...(memberSnaps ? { memberAssignments: memberSnaps } : {}),
        };
      });

      const plannedUpdates: GuestSeatSnapshot[] = [];
      if (targetTableId) {
        const targetTable = currentState.tables.find((t) => t.id === targetTableId);
        const cap = targetTable?.capacity ?? 50;
        const otherOccupants = currentState.guests.filter(
          (g) => !batchIdSet.has(g.id) && guestHasMemberAtTable(g, targetTableId)
        );
        const usedSeats = new Set<number>();
        if (otherOccupants.length > 0) {
          const resolved = resolveDetailedSeatAssignments(otherOccupants, cap, targetTableId);
          resolved.forEach((_entry, s) => {
            if (s >= 1 && s <= cap) {
              usedSeats.add(s);
            }
          });
        }

        const allocateParty = (
          partySize: number
        ): { primarySeat: number | null; plusOneSeats: number[] } => {
          const needed = Math.max(1, partySize);
          if (needed <= cap) {
            for (let start = 1; start <= cap - needed + 1; start++) {
              let fits = true;
              for (let offset = 0; offset < needed; offset++) {
                if (usedSeats.has(start + offset)) {
                  fits = false;
                  break;
                }
              }
              if (fits) {
                const plusOneSeats: number[] = [];
                usedSeats.add(start);
                for (let offset = 1; offset < needed; offset++) {
                  const s = start + offset;
                  usedSeats.add(s);
                  plusOneSeats.push(s);
                }
                return { primarySeat: start, plusOneSeats };
              }
            }
          }
          const chosen: number[] = [];
          for (let i = 1; i <= cap && chosen.length < needed; i++) {
            if (!usedSeats.has(i)) {
              chosen.push(i);
            }
          }
          if (chosen.length === 0) return { primarySeat: null, plusOneSeats: [] };
          for (const s of chosen) usedSeats.add(s);
          return { primarySeat: chosen[0], plusOneSeats: chosen.slice(1) };
        };

        for (const id of uniqueIds) {
          const existing = currentState.guests.find((g) => g.id === id);
          if (!existing) continue;
          const partySize = getGuestPartySize(existing);
          const plusOneCount = Math.max(0, partySize - 1);
          let seat: number | null = null;
          let plusOneSeats: number[] = [];

          const prevPlusOneSeats =
            existing.tableId === targetTableId && Array.isArray(existing.plusOneSeatNumbers)
              ? existing.plusOneSeatNumbers
              : [];

          if (
            existing.tableId === targetTableId &&
            typeof existing.seatNumber === 'number' &&
            existing.seatNumber >= 1 &&
            existing.seatNumber <= cap &&
            !usedSeats.has(existing.seatNumber) &&
            prevPlusOneSeats.length === plusOneCount &&
            prevPlusOneSeats.every(
              (s) => s >= 1 && s <= cap && s !== existing.seatNumber && !usedSeats.has(s)
            )
          ) {
            usedSeats.add(existing.seatNumber);
            for (const s of prevPlusOneSeats) usedSeats.add(s);
            seat = existing.seatNumber;
            plusOneSeats = [...prevPlusOneSeats];
          } else if (
            existing.tableId === targetTableId &&
            typeof existing.seatNumber === 'number' &&
            existing.seatNumber >= 1 &&
            existing.seatNumber + partySize - 1 <= cap &&
            Array.from({ length: partySize }, (_, off) => existing.seatNumber! + off).every(
              (s) => !usedSeats.has(s)
            )
          ) {
            usedSeats.add(existing.seatNumber);
            seat = existing.seatNumber;
            for (let off = 1; off < partySize; off++) {
              const s = existing.seatNumber + off;
              usedSeats.add(s);
              plusOneSeats.push(s);
            }
          } else {
            const allocated = allocateParty(partySize);
            seat = allocated.primarySeat;
            plusOneSeats = allocated.plusOneSeats;
          }

          plannedUpdates.push({
            invitationCodeId: id,
            tableId: targetTableId,
            seatNumber: seat,
            ...(plusOneSeats.length > 0 ? { plusOneSeatNumbers: plusOneSeats } : {}),
          });
        }
      } else {
        for (const id of uniqueIds) {
          const existing = currentState.guests.find((g) => g.id === id);
          if (!existing) continue;
          if (sourceTableId && Array.isArray(existing.members) && existing.members.length > 0) {
            const hasExplicitMemberTables = existing.members.some(
              (m) => typeof m.tableId === 'string' && m.tableId.length > 0
            );
            const nextMembers = existing.members.map((m) => {
              const effectiveTid = hasExplicitMemberTables
                ? (typeof m.tableId === 'string' && m.tableId.length > 0 ? m.tableId : null)
                : (existing.tableId ?? null);
              return effectiveTid === sourceTableId
                ? { ...m, tableId: null, seatNumber: null }
                : m;
            });
            const remainingSeated = nextMembers.filter(
              (m) => typeof m.tableId === 'string' && m.tableId.length > 0
            );
            const nextTableId = remainingSeated[0]?.tableId ?? null;
            const sameTableRemaining = nextTableId
              ? remainingSeated.filter((m) => m.tableId === nextTableId)
              : [];
            const nextPrimarySeat =
              typeof sameTableRemaining[0]?.seatNumber === 'number'
                ? sameTableRemaining[0].seatNumber
                : null;
            const nextPlusOnes = sameTableRemaining
              .slice(1)
              .map((m) => m.seatNumber)
              .filter((s): s is number => typeof s === 'number' && s >= 1);
            const memberAssignments: MemberSeatSnapshot[] = nextMembers
              .filter((m): m is typeof m & { id: string } => Boolean(m.id))
              .map((m) => ({
                memberId: m.id,
                tableId: typeof m.tableId === 'string' && m.tableId.length > 0 ? m.tableId : null,
                seatNumber:
                  typeof m.tableId === 'string' && m.tableId.length > 0 && typeof m.seatNumber === 'number'
                    ? m.seatNumber
                    : null,
              }));
            plannedUpdates.push({
              invitationCodeId: id,
              tableId: nextTableId,
              seatNumber: nextPrimarySeat,
              ...(nextPlusOnes.length > 0 ? { plusOneSeatNumbers: nextPlusOnes } : {}),
              ...(memberAssignments.length > 0 ? { memberAssignments } : {}),
            });
          } else {
            plannedUpdates.push({
              invitationCodeId: id,
              tableId: null,
              seatNumber: null,
            });
          }
        }
      }

      const resolvedLabel =
        snapshotLabel || (targetTableId ? 'Household Assignment' : 'Clear Seats');

      dispatch({
        type: 'ASSIGN_BATCH_OPTIMISTIC',
        payload: {
          updates: plannedUpdates,
          snapshotLabel: resolvedLabel,
          pushUndo: true,
        },
      });

      try {
        const res = await fetch(withBasePath('/api/admin/seating/assign'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            invitationCodeIds: uniqueIds,
            tableId: targetTableId,
            ...(sourceTableId ? { sourceTableId } : {}),
            action: targetTableId ? 'assignBatch' : 'clearTable',
          }),
        });

        if (!res.ok) {
          const errorData = await res.json().catch(() => ({}));
          if (errorData.error && res.status === 400) {
            throw new Error(errorData.error);
          }
          throw new Error(
            targetTableId ? 'Failed to assign household seats' : 'Failed to clear table seats'
          );
        }

        const json = await res.json().catch(() => ({}));
        const payload = json?.data ?? json;
        if (Array.isArray(payload?.updatedGuests)) {
          dispatch({
            type: 'CONFIRM_BATCH_ASSIGN',
            payload: {
              updatedGuests: payload.updatedGuests,
            },
          });
        }
        return true;
      } catch (err: unknown) {
        dispatch({
          type: 'REVERT_BATCH_ASSIGN',
          payload: {
            previousAssignments,
            popUndo: true,
          },
        });
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Error updating seat assignments';
        toastRef.current?.addToast(message, 'error');
        return false;
      }
    },
    []
  );

  const clearTableSeats = useCallback(
    async (tableId: string): Promise<boolean> => {
      const currentState = stateRef.current;
      const targetTable = currentState.tables.find((t) => t.id === tableId);
      const seatedGuestIds = currentState.guests
        .filter(
          (g) =>
            g.tableId === tableId ||
            (Array.isArray(g.members) && g.members.some((m) => m.tableId === tableId))
        )
        .map((g) => g.id);
      if (seatedGuestIds.length === 0) {
        return true;
      }
      return assignGuestsToTable(
        seatedGuestIds,
        null,
        targetTable ? `Clear ${targetTable.name}` : 'Clear Seats',
        tableId
      );
    },
    [assignGuestsToTable]
  );

  const undoLastBatchAction = useCallback(async (): Promise<boolean> => {
    const currentState = stateRef.current;
    const currentStack = currentState.undoStack || [];
    if (currentStack.length === 0) {
      return false;
    }

    const snapshot = currentStack[currentStack.length - 1];
    const restoreIds = new Set(snapshot.assignments.map((a) => a.invitationCodeId));

    // Capture current assignments before applying undo so we can revert if network fails
    const claimedSeatsByTable = collectClaimedSeatsByTable(snapshot.assignments);

    const preUndoAssignments: GuestSeatSnapshot[] = currentState.guests
      .filter((g) => {
        if (restoreIds.has(g.id)) return true;
        if (guestHasExplicitMemberTables(g) && Array.isArray(g.members)) {
          return g.members.some(
            (m) =>
              Boolean(m.tableId) &&
              typeof m.seatNumber === 'number' &&
              Boolean(claimedSeatsByTable.get(m.tableId!)?.has(m.seatNumber))
          );
        }
        const claimed = g.tableId ? claimedSeatsByTable.get(g.tableId) : undefined;
        if (!claimed) return false;
        if (typeof g.seatNumber === 'number' && claimed.has(g.seatNumber)) return true;
        if (
          Array.isArray(g.plusOneSeatNumbers) &&
          g.plusOneSeatNumbers.some((ps) => typeof ps === 'number' && claimed.has(ps))
        ) {
          return true;
        }
        if (
          Array.isArray(g.members) &&
          g.members.some((m) => typeof m.seatNumber === 'number' && claimed.has(m.seatNumber))
        ) {
          return true;
        }
        return false;
      })
      .map((g) => {
        const memberSnaps = captureMemberSnapshots(g);
        return {
          invitationCodeId: g.id,
          tableId: g.tableId ?? null,
          seatNumber: g.seatNumber ?? null,
          ...(Array.isArray(g.plusOneSeatNumbers) && g.plusOneSeatNumbers.length > 0
            ? { plusOneSeatNumbers: g.plusOneSeatNumbers }
            : {}),
          ...(memberSnaps ? { memberAssignments: memberSnaps } : {}),
        };
      });

    dispatch({ type: 'APPLY_UNDO_OPTIMISTIC' });

    let isUnrecoverableClientError = false;

    try {
      const res = await fetch(withBasePath('/api/admin/seating/assign'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignments: snapshot.assignments,
          action: 'undo',
        }),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        isUnrecoverableClientError =
          res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
        if (errorData.error && isUnrecoverableClientError) {
          throw new Error(errorData.error);
        }
        throw new Error('Failed to undo seat assignments');
      }

      const json = await res.json().catch(() => ({}));
      const payload = json?.data ?? json;
      if (Array.isArray(payload?.updatedGuests)) {
        dispatch({
          type: 'CONFIRM_BATCH_ASSIGN',
          payload: {
            updatedGuests: payload.updatedGuests,
          },
        });
      }
      toastRef.current?.addToast(`Restored seats prior to ${snapshot.label}.`, 'success');
      return true;
    } catch (err: unknown) {
      dispatch({
        type: 'REVERT_BATCH_ASSIGN',
        payload: {
          previousAssignments: preUndoAssignments,
          ...(isUnrecoverableClientError ? {} : { restoreUndoSnapshot: snapshot }),
        },
      });
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Error undoing seat assignments';
      toastRef.current?.addToast(message, 'error');
      return false;
    }
  }, []);

  // Table CRUD handlers
  const saveTable = useCallback(
    async (tableData: Partial<SeatingTableDTO>): Promise<boolean> => {
      try {
        if (tableData.id) {
          const res = await fetch(withBasePath(`/api/admin/seating-tables/${tableData.id}`), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(tableData),
          });
          if (!res.ok) throw new Error('Failed to update table');
          const rawJson = await res.json();
          const updatedTable: SeatingTableDTO = rawJson?.data ?? rawJson;
          dispatch({
            type: 'UPDATE_TABLE',
            payload: updatedTable,
          });
          invalidateSeatingAndMilestoneCaches(queryClient);
          return true;
        } else {
          const tableCount = stateRef.current.tables.length;
          const defaultX = (tableCount % 4) * 180 + 40;
          const defaultY = Math.floor(tableCount / 4) * 180 + 40;
          const resolvedShape = tableData.shape ?? 'round';
          const shapeDefaults = getDefaultShapeDimensions(resolvedShape);
          const isLandmark = isLandmarkTableShape(resolvedShape);
          const res = await fetch(withBasePath('/api/admin/seating-tables'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              x: defaultX,
              y: defaultY,
              shape: resolvedShape,
              capacity: isLandmark ? 0 : shapeDefaults.defaultCapacity,
              width: shapeDefaults.width,
              height: shapeDefaults.height,
              rotation: 0,
              ...tableData,
              ...(isLandmark ? { capacity: 0 } : {}),
            }),
          });
          if (!res.ok) throw new Error('Failed to create table');
          const rawJson = await res.json();
          const createdTable: SeatingTableDTO = rawJson?.data ?? rawJson;
          dispatch({
            type: 'CREATE_TABLE',
            payload: createdTable,
          });
          invalidateSeatingAndMilestoneCaches(queryClient);
          return true;
        }
      } catch (err: unknown) {
        const message = err instanceof Error && err.message ? err.message : 'Error saving table';
        toastRef.current?.addToast(message, 'error');
        return false;
      }
    },
    [queryClient]
  );

  const deleteTable = useCallback(
    async (tableId: string): Promise<boolean> => {
      const currentState = stateRef.current;
      const tableToDelete = currentState.tables.find((t) => t.id === tableId);
      if (!tableToDelete) return false;

      const affectedGuests = currentState.guests
        .filter((g) => guestHasMemberAtTable(g, tableId))
        .map((g) => {
          const memberSnaps = captureMemberSnapshots(g);
          return {
            id: g.id,
            tableId: g.tableId,
            seatNumber: g.seatNumber,
            plusOneSeatNumbers: g.plusOneSeatNumbers,
            ...(memberSnaps ? { memberAssignments: memberSnaps } : {}),
          };
        });
      const previousUndoStack = currentState.undoStack ? [...currentState.undoStack] : [];

      dispatch({
        type: 'DELETE_TABLE',
        payload: { tableId },
      });

      try {
        const res = await fetch(withBasePath(`/api/admin/seating-tables/${tableId}`), {
          method: 'DELETE',
        });
        if (!res.ok) throw new Error('Failed to delete table');
        invalidateSeatingAndMilestoneCaches(queryClient);
        return true;
      } catch (err: unknown) {
        dispatch({
          type: 'REVERT_DELETE_TABLE',
          payload: {
            table: tableToDelete,
            affectedGuests,
            previousUndoStack,
          },
        });
        const message = err instanceof Error && err.message ? err.message : 'Error deleting table';
        toastRef.current?.addToast(message, 'error');
        return false;
      }
    },
    [queryClient]
  );

  const updateTablePosition = useCallback(
    async (tableId: string, x: number, y: number): Promise<boolean> => {
      const targetTable = stateRef.current.tables.find((t) => t.id === tableId);
      const prevX = targetTable?.x ?? 0;
      const prevY = targetTable?.y ?? 0;

      dispatch({
        type: 'UPDATE_TABLE_POSITION',
        payload: { tableId, x, y },
      });

      try {
        const res = await fetch(withBasePath(`/api/admin/seating-tables/${tableId}`), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ x, y }),
        });
        if (!res.ok) throw new Error('Failed to update table position');
        return true;
      } catch (err: unknown) {
        dispatch({
          type: 'REVERT_TABLE_POSITION',
          payload: { tableId, x: prevX, y: prevY },
        });
        const message =
          err &&
          typeof err === 'object' &&
          'message' in err &&
          typeof (err as { message: unknown }).message === 'string' &&
          (err as { message: string }).message
            ? (err as { message: string }).message
            : 'Error updating table position';
        toastRef.current?.addToast(message, 'error');
        return false;
      }
    },
    []
  );

  const updateTableRotation = useCallback(
    async (tableId: string, rotation: number): Promise<boolean> => {
      const targetTable = stateRef.current.tables.find((t) => t.id === tableId);
      const prevRotation = targetTable?.rotation ?? 0;

      dispatch({
        type: 'UPDATE_TABLE_ROTATION',
        payload: { tableId, rotation },
      });

      try {
        const res = await fetch(withBasePath(`/api/admin/seating-tables/${tableId}`), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rotation }),
        });
        if (!res.ok) throw new Error('Failed to update table rotation');
        return true;
      } catch (err: unknown) {
        dispatch({
          type: 'REVERT_TABLE_ROTATION',
          payload: { tableId, rotation: prevRotation },
        });
        const message =
          err &&
          typeof err === 'object' &&
          'message' in err &&
          typeof (err as { message: unknown }).message === 'string' &&
          (err as { message: string }).message
            ? (err as { message: string }).message
            : 'Error updating table rotation';
        toastRef.current?.addToast(message, 'error');
        return false;
      }
    },
    []
  );

  const undoStack = state.undoStack || [];
  const canUndo = undoStack.length > 0;
  const undoLabel = canUndo ? undoStack[undoStack.length - 1].label : null;

  return {
    tables: state.tables,
    allGuests: state.guests,
    unassignedGuests,
    hiddenSampleTableCount: state.hiddenSampleTableCount ?? 0,
    hiddenSampleGuestCount: state.hiddenSampleGuestCount ?? 0,
    isLoading: state.isLoading,
    errorMsg: state.error,
    assignGuestToTable,
    assignGuestsToTable,
    clearTableSeats,
    undoLastBatchAction,
    canUndo,
    undoLabel,
    unassignGuest,
    applyAutoAssignResult,
    saveTable,
    deleteTable,
    updateTablePosition,
    updateTableRotation,
  };
}
