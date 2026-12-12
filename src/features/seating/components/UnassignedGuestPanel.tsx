'use client';

import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/forms';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import {
  InvitationCodeDTO,
  formatGuestCustomAnswers,
  formatGuestMealSelections,
  formatGuestPlusOneNames,
} from '@/features/registry';
import { SeatingTableDTO } from '../schemas';
import { resolveDetailedSeatAssignments } from '../seatLayout';
import type { AssignSeatOptions } from '../admin.service';
import {
  ADDRESS_COLLECTION_TAG,
  getAttendingPlusOneCount,
  getGuestAttendanceStatus,
  getGuestPartySize,
  getGuestPlusOneNamesList,
  getGuestsHeadcount,
  getHouseholdSeatingProgress,
  getSeatingPartyDisplaySummary,
  isGuestEligibleForSeating,
  isLandmarkTable,
} from '../utils/seatingHelpers';
import { withBasePath } from '@/lib/basePath';

const POINTER_DRAG_THRESHOLD_PX = 8;

type GuestPointerDragPayload =
  | {
    kind: 'guest';
    guestId: string;
    label: string;
  }
  | {
    kind: 'member';
    guestId: string;
    memberId: string;
    label: string;
  }
  | {
    kind: 'household';
    memberIds: string[];
    householdName: string;
    label: string;
  };

interface ActiveGuestPointerDrag {
  payload: GuestPointerDragPayload;
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  isDragging: boolean;
  captureElement: HTMLElement | null;
}

type RsvpFilterValue = 'all' | 'attending' | 'pending';

interface HouseholdGroupItem {
  kind: 'household';
  key: string;
  householdName: string;
  members: InvitationCodeDTO[];
}

interface SoloGuestItem {
  kind: 'solo';
  key: string;
  guest: InvitationCodeDTO;
}

type PanelDisplayItem = HouseholdGroupItem | SoloGuestItem;

interface UnassignedGuestPanelProps {
  unassignedGuests: InvitationCodeDTO[];
  tables: SeatingTableDTO[];
  onAssignGuestToTable: (
    guestId: string,
    tableId: string,
    seatNumber?: number,
    options?: AssignSeatOptions
  ) => void;
  onAssignGuestsToTable?: (guestIds: string[], tableId: string) => void | Promise<boolean>;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  onAutoAssignComplete?: (result: { assignedCount: number; unassignedCount: number; assignedGuests: any[] }) => void;
}

export const UnassignedGuestPanel = React.memo(function UnassignedGuestPanel({
  unassignedGuests,
  tables,
  onAssignGuestToTable,
  onAssignGuestsToTable,
  searchQuery,
  onSearchQueryChange,
  onAutoAssignComplete,
}: UnassignedGuestPanelProps) {
  const toast = useOptionalToast();
  const [isAutoAssigning, setIsAutoAssigning] = useState(false);
  const [includePending, setIncludePending] = useState(true);
  const [keepHouseholdsIntact, setKeepHouseholdsIntact] = useState(false);
  const [internalSearchTerm, setInternalSearchTerm] = useState('');
  const [rsvpFilter, setRsvpFilter] = useState<RsvpFilterValue>('all');
  const [partyGroupFilter, setPartyGroupFilter] = useState<string>('all');
  const [partyTagFilter, setPartyTagFilter] = useState<string>('all');

  const [selectedGuestForModal, setSelectedGuestForModal] = useState<InvitationCodeDTO | null>(null);
  const [selectedMemberForModal, setSelectedMemberForModal] = useState<{
    memberId: string;
    displayName: string;
  } | null>(null);
  const [expandedGuestIds, setExpandedGuestIds] = useState<Record<string, boolean>>({});
  const [targetTableId, setTargetTableId] = useState<string>('');
  const [targetSeatNumber, setTargetSeatNumber] = useState<number | undefined>(undefined);

  const [selectedHouseholdForModal, setSelectedHouseholdForModal] = useState<HouseholdGroupItem | null>(null);
  const [targetHouseholdTableId, setTargetHouseholdTableId] = useState<string>('');

  const guestTables = useMemo(() => tables.filter((t) => !isLandmarkTable(t)), [tables]);
  const tableNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tables) {
      map.set(t.id, t.name);
    }
    return map;
  }, [tables]);
  const unassignedById = useMemo(() => {
    const map = new Map<string, InvitationCodeDTO>();
    for (const g of unassignedGuests) {
      map.set(g.id, g);
    }
    return map;
  }, [unassignedGuests]);

  const [activePointerDrag, setActivePointerDrag] = useState<ActiveGuestPointerDrag | null>(null);
  const activePointerDragRef = useRef<ActiveGuestPointerDrag | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const latestPropsRef = useRef({
    tables,
    unassignedById,
    onAssignGuestToTable,
    onAssignGuestsToTable,
    toast,
  });
  latestPropsRef.current = {
    tables,
    unassignedById,
    onAssignGuestToTable,
    onAssignGuestsToTable,
    toast,
  };

  const detachDragWindowListeners = useCallback(() => {
    if (dragCleanupRef.current) {
      dragCleanupRef.current();
      dragCleanupRef.current = null;
    }
  }, []);

  const clearPointerDrag = useCallback(() => {
    const drag = activePointerDragRef.current;
    if (drag?.captureElement) {
      try {
        drag.captureElement.releasePointerCapture?.(drag.pointerId);
      } catch {
        // Ignore release errors when pointer was already released
      }
    }
    activePointerDragRef.current = null;
    detachDragWindowListeners();
    setActivePointerDrag(null);
  }, [detachDragWindowListeners]);

  const updatePointerDragPosition = useCallback((pointerId: number | undefined, clientX: number, clientY: number) => {
    const drag = activePointerDragRef.current;
    if (!drag || (pointerId !== undefined && drag.pointerId !== undefined && drag.pointerId !== pointerId)) return;

    const distance = Math.hypot(clientX - drag.startX, clientY - drag.startY);
    const shouldDrag = drag.isDragging || distance >= POINTER_DRAG_THRESHOLD_PX;
    if (!shouldDrag) return;

    if (!drag.isDragging && drag.captureElement) {
      try {
        drag.captureElement.setPointerCapture?.(drag.pointerId);
      } catch {
        // Ignore synthetic events in test environments where pointerId isn't active
      }
    }

    const nextDrag: ActiveGuestPointerDrag = {
      ...drag,
      clientX,
      clientY,
      isDragging: true,
    };
    activePointerDragRef.current = nextDrag;
    setActivePointerDrag(nextDrag);
  }, []);

  const finishPointerDrag = useCallback((pointerId: number | undefined, clientX: number, clientY: number) => {
    const drag = activePointerDragRef.current;
    if (!drag || (pointerId !== undefined && drag.pointerId !== undefined && drag.pointerId !== pointerId)) return;

    const wasDragging = drag.isDragging;
    const payload = drag.payload;
    clearPointerDrag();

    if (!wasDragging || typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') {
      return;
    }

    const hitElement = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    if (!hitElement) return;

    const seatEl = hitElement.closest?.('[data-seat-number][data-table-id]') as HTMLElement | null;
    const tableEl = hitElement.closest?.('[data-table-id]') as HTMLElement | null;
    const resolvedTableId = seatEl?.getAttribute('data-table-id') || tableEl?.getAttribute('data-table-id');
    if (!resolvedTableId) return;

    const {
      tables: currentTables,
      unassignedById: guestLookup,
      onAssignGuestToTable: assignFn,
      onAssignGuestsToTable: assignBatchFn,
      toast: currentToast,
    } = latestPropsRef.current;
    const targetTable = currentTables.find((t) => t.id === resolvedTableId);

    if (targetTable && isLandmarkTable(targetTable)) {
      currentToast?.addToast(`Cannot assign guests to landmark "${targetTable.name}".`, 'error');
      return;
    }

    if (payload.kind === 'member') {
      if (targetTable) {
        const seatedHeadcount = getGuestsHeadcount(targetTable.invitationCodes || [], targetTable.id);
        if (seatedHeadcount + 1 > targetTable.capacity) {
          currentToast?.addToast(
            `Table "${targetTable.name}" has reached its maximum capacity of ${targetTable.capacity}.`,
            'error'
          );
          return;
        }
      }

      const rawSeat = seatEl?.getAttribute('data-seat-number');
      const parsedSeat = rawSeat ? parseInt(rawSeat, 10) : NaN;
      const memberOptions: AssignSeatOptions = {
        scope: 'attendee',
        memberId: payload.memberId,
      };
      if (!Number.isNaN(parsedSeat) && parsedSeat >= 1) {
        assignFn(payload.guestId, resolvedTableId, parsedSeat, memberOptions);
      } else {
        assignFn(payload.guestId, resolvedTableId, undefined, memberOptions);
      }
      return;
    }

    if (payload.kind === 'household') {
      if (targetTable) {
        const currentSeatedIds = new Set((targetTable.invitationCodes || []).map((g) => g.id));
        const seatedHeadcount = getGuestsHeadcount(targetTable.invitationCodes || [], targetTable.id);
        const incomingCount = payload.memberIds
          .filter((id) => !currentSeatedIds.has(id))
          .reduce((sum, id) => {
            const g = guestLookup.get(id);
            return sum + (g ? getGuestPartySize(g) : 1);
          }, 0);
        const availableSeats = Math.max(0, targetTable.capacity - seatedHeadcount);
        if (incomingCount > availableSeats) {
          currentToast?.addToast(
            `Table "${targetTable.name}" only has ${availableSeats} open seat${availableSeats === 1 ? '' : 's'} for ${incomingCount} household members.`,
            'error'
          );
          return;
        }
      }

      if (assignBatchFn) {
        void assignBatchFn(payload.memberIds, resolvedTableId);
      } else {
        payload.memberIds.forEach((id) => assignFn(id, resolvedTableId));
      }
      return;
    }

    if (targetTable) {
      const isAlreadyAtTable = targetTable.invitationCodes?.some((g) => g.id === payload.guestId);
      const seatedHeadcount = getGuestsHeadcount(
        (targetTable.invitationCodes || []).filter((g) => g.id !== payload.guestId),
        targetTable.id
      );
      const draggedGuest = guestLookup.get(payload.guestId);
      const partySize = draggedGuest ? getGuestPartySize(draggedGuest) : 1;
      if (!isAlreadyAtTable && seatedHeadcount + partySize > targetTable.capacity) {
        const availableSeats = Math.max(0, targetTable.capacity - seatedHeadcount);
        if (availableSeats <= 0) {
          currentToast?.addToast(
            `Table "${targetTable.name}" has reached its maximum capacity of ${targetTable.capacity}.`,
            'error'
          );
        } else {
          currentToast?.addToast(
            `Table "${targetTable.name}" only has ${availableSeats} open seat${availableSeats === 1 ? '' : 's'} (${partySize} seats needed).`,
            'error'
          );
        }
        return;
      }
    }

    const rawSeat = seatEl?.getAttribute('data-seat-number');
    const parsedSeat = rawSeat ? parseInt(rawSeat, 10) : NaN;
    if (!Number.isNaN(parsedSeat) && parsedSeat >= 1) {
      assignFn(payload.guestId, resolvedTableId, parsedSeat);
    } else {
      assignFn(payload.guestId, resolvedTableId);
    }
  }, [clearPointerDrag]);

  useEffect(() => {
    return () => {
      detachDragWindowListeners();
    };
  }, [detachDragWindowListeners]);

  const startPayloadPointerDrag = (e: React.PointerEvent, payload: GuestPointerDragPayload) => {
    if (e.pointerType === 'mouse' && typeof e.button === 'number' && e.button !== 0) return;
    const targetNode = e.target as HTMLElement | null;
    if (targetNode?.closest?.('button')) {
      return;
    }

    const captureElement = e.currentTarget as HTMLElement;
    const nextDrag: ActiveGuestPointerDrag = {
      payload,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      clientX: e.clientX,
      clientY: e.clientY,
      isDragging: false,
      captureElement,
    };
    activePointerDragRef.current = nextDrag;
    setActivePointerDrag(nextDrag);

    detachDragWindowListeners();
    const onWinMove = (ev: PointerEvent) => updatePointerDragPosition(ev.pointerId, ev.clientX, ev.clientY);
    const onWinUp = (ev: PointerEvent) => finishPointerDrag(ev.pointerId, ev.clientX, ev.clientY);
    const onWinCancel = (ev: PointerEvent) => {
      const drag = activePointerDragRef.current;
      if (drag && (ev.pointerId === undefined || drag.pointerId === ev.pointerId)) {
        clearPointerDrag();
      }
    };
    const onWinKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && activePointerDragRef.current) {
        clearPointerDrag();
      }
    };

    window.addEventListener('pointermove', onWinMove);
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', onWinCancel);
    window.addEventListener('keydown', onWinKeyDown);
    dragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onWinMove);
      window.removeEventListener('pointerup', onWinUp);
      window.removeEventListener('pointercancel', onWinCancel);
      window.removeEventListener('keydown', onWinKeyDown);
    };
  };

  const handleCardPointerDown = (e: React.PointerEvent, guest: InvitationCodeDTO) => {
    startPayloadPointerDrag(e, {
      kind: 'guest',
      guestId: guest.id,
      label: guest.guestName,
    });
  };

  const handleMemberPointerDown = (
    e: React.PointerEvent,
    guest: InvitationCodeDTO,
    memberId: string,
    displayName: string
  ) => {
    e.stopPropagation();
    startPayloadPointerDrag(e, {
      kind: 'member',
      guestId: guest.id,
      memberId,
      label: displayName,
    });
  };

  const handleHouseholdPointerDown = (
    e: React.PointerEvent,
    householdName: string,
    memberIds: string[]
  ) => {
    startPayloadPointerDrag(e, {
      kind: 'household',
      memberIds,
      householdName,
      label: `🏠 ${householdName} (${memberIds.length})`,
    });
  };

  const handleCardPointerMove = (e: React.PointerEvent) => {
    updatePointerDragPosition(e.pointerId, e.clientX, e.clientY);
  };

  const handleCardPointerUp = (e: React.PointerEvent) => {
    finishPointerDrag(e.pointerId, e.clientX, e.clientY);
  };

  const handleCardPointerCancel = (e: React.PointerEvent) => {
    const drag = activePointerDragRef.current;
    if (drag && (e.pointerId === undefined || drag.pointerId === e.pointerId)) {
      clearPointerDrag();
    }
  };

  const currentSearchQuery = searchQuery !== undefined ? searchQuery : internalSearchTerm;

  const handleSearchChange = (val: string) => {
    if (onSearchQueryChange) {
      onSearchQueryChange(val);
    } else {
      setInternalSearchTerm(val);
    }
  };

  // Always exclude declined RSVPs and public address-collection rows from the seating pool
  const eligibleGuests = useMemo(
    () => unassignedGuests.filter((guest) => isGuestEligibleForSeating(guest)),
    [unassignedGuests]
  );

  const unassignedHeadcount = useMemo(
    () =>
      eligibleGuests.reduce(
        (sum, guest) => sum + getHouseholdSeatingProgress(guest).unseatedCount,
        0
      ),
    [eligibleGuests]
  );

  const partyGroupOptions = useMemo(() => {
    const groups = new Set<string>();
    for (const guest of eligibleGuests) {
      const trimmed = guest.partyGroup?.trim();
      if (trimmed) {
        groups.add(trimmed);
      }
    }
    return Array.from(groups).sort((a, b) => a.localeCompare(b));
  }, [eligibleGuests]);

  const partyTagOptions = useMemo(() => {
    const tags = new Set<string>();
    for (const guest of eligibleGuests) {
      if (Array.isArray(guest.partyTags)) {
        for (const rawTag of guest.partyTags) {
          const trimmed = rawTag.trim();
          if (trimmed && trimmed.toLowerCase() !== ADDRESS_COLLECTION_TAG) {
            tags.add(trimmed);
          }
        }
      }
    }
    return Array.from(tags).sort((a, b) => a.localeCompare(b));
  }, [eligibleGuests]);

  const filteredGuests = useMemo(() => {
    const term = currentSearchQuery.trim().toLowerCase();

    return eligibleGuests.filter((guest) => {
      if (rsvpFilter !== 'all') {
        const status = getGuestAttendanceStatus(guest);
        if (status !== rsvpFilter) return false;
      }

      if (partyGroupFilter !== 'all') {
        if ((guest.partyGroup?.trim() || '') !== partyGroupFilter) return false;
      }

      if (partyTagFilter !== 'all') {
        if (!Array.isArray(guest.partyTags) || !guest.partyTags.some((t) => t.trim() === partyTagFilter)) {
          return false;
        }
      }

      if (!term) return true;

      const matchesName = guest.guestName.toLowerCase().includes(term);
      const matchesMemberNames = Array.isArray(guest.members)
        ? guest.members.some((m) =>
          [m.fullName, m.firstName, m.lastName]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(term)
        )
        : false;
      const matchesPlusOne =
        getGuestPlusOneNamesList(guest).some((n) => n.toLowerCase().includes(term)) ||
        formatGuestPlusOneNames(guest).toLowerCase().includes(term);
      const matchesCode = guest.code ? guest.code.toLowerCase().includes(term) : false;
      const matchesHousehold = guest.householdName ? guest.householdName.toLowerCase().includes(term) : false;
      const matchesGroup = guest.partyGroup ? guest.partyGroup.toLowerCase().includes(term) : false;
      const matchesTags = guest.partyTags ? guest.partyTags.some((t) => t.toLowerCase().includes(term)) : false;
      const matchesDiet = guest.dietaryNotes ? guest.dietaryNotes.toLowerCase().includes(term) : false;
      const matchesMeals = formatGuestMealSelections(guest).toLowerCase().includes(term);
      const matchesCustomAnswers = formatGuestCustomAnswers(guest).toLowerCase().includes(term);
      return (
        matchesName ||
        matchesMemberNames ||
        matchesPlusOne ||
        matchesCode ||
        matchesHousehold ||
        matchesGroup ||
        matchesTags ||
        matchesDiet ||
        matchesMeals ||
        matchesCustomAnswers
      );
    });
  }, [eligibleGuests, rsvpFilter, partyGroupFilter, partyTagFilter, currentSearchQuery]);

  // Group filtered guests sharing a non-empty householdName (2+ members) while preserving first-seen order
  const displayItems = useMemo<PanelDisplayItem[]>(() => {
    const householdBuckets = new Map<string, { displayName: string; members: InvitationCodeDTO[] }>();
    for (const guest of filteredGuests) {
      const hh = guest.householdName?.trim();
      if (!hh) continue;
      const key = hh.toLowerCase();
      const existing = householdBuckets.get(key);
      if (existing) {
        existing.members.push(guest);
      } else {
        householdBuckets.set(key, { displayName: hh, members: [guest] });
      }
    }

    const emittedHouseholds = new Set<string>();
    const items: PanelDisplayItem[] = [];

    for (const guest of filteredGuests) {
      const hh = guest.householdName?.trim();
      if (hh) {
        const key = hh.toLowerCase();
        const bucket = householdBuckets.get(key);
        if (bucket && bucket.members.length >= 2) {
          if (!emittedHouseholds.has(key)) {
            emittedHouseholds.add(key);
            items.push({
              kind: 'household',
              key: `household-${key}`,
              householdName: bucket.displayName,
              members: bucket.members,
            });
          }
          continue;
        }
      }
      items.push({
        kind: 'solo',
        key: guest.id,
        guest,
      });
    }

    return items;
  }, [filteredGuests]);

  const handleDragStart = (e: React.DragEvent, guestId: string) => {
    e.stopPropagation();
    clearPointerDrag();
    e.dataTransfer.setData('text/plain', guestId);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleMemberDragStart = (e: React.DragEvent, guestId: string, memberId: string) => {
    e.stopPropagation();
    clearPointerDrag();
    e.dataTransfer.setData('application/x-seating-member', JSON.stringify({ guestId, memberId }));
    e.dataTransfer.setData('text/plain', `member:${guestId}:${memberId}`);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleHouseholdDragStart = (e: React.DragEvent, memberIds: string[]) => {
    clearPointerDrag();
    e.dataTransfer.setData('text/plain', `household:${memberIds.join(',')}`);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleAutoAssignAll = async () => {
    setIsAutoAssigning(true);
    try {
      const fetchInit: RequestInit = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      };
      if (!includePending || keepHouseholdsIntact) {
        fetchInit.body = JSON.stringify({
          ...(!includePending ? { includePending: false } : {}),
          ...(keepHouseholdsIntact ? { keepHouseholdsIntact: true } : {}),
        });
      }

      const res = await fetch(withBasePath('/api/admin/seating/auto-assign'), fetchInit);

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to auto-assign seats');
      }

      const json = await res.json();
      const payload = json.data || json;
      const assignedCount = payload.assignedCount ?? 0;
      const unassignedCount = payload.unassignedCount ?? 0;

      let summaryMsg = `Successfully auto-assigned ${assignedCount} guest${assignedCount === 1 ? '' : 's'} across reception tables.`;
      if (assignedCount === 0) {
        summaryMsg = 'No guests could be auto-assigned. Please verify table capacities.';
      } else if (unassignedCount > 0) {
        summaryMsg = `Auto-assigned ${assignedCount} guest${assignedCount === 1 ? '' : 's'} (${unassignedCount} remaining unseated due to capacity).`;
      }

      toast?.addToast(summaryMsg, 'success');
      onAutoAssignComplete?.(payload);
    } catch (err: any) {
      toast?.addToast(err.message || 'Error executing auto-assignment', 'error');
    } finally {
      setIsAutoAssigning(false);
    }
  };

  const handleQuickAssignSubmit = (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (selectedGuestForModal && targetTableId) {
      if (selectedMemberForModal) {
        onAssignGuestToTable(selectedGuestForModal.id, targetTableId, targetSeatNumber, {
          scope: 'attendee',
          memberId: selectedMemberForModal.memberId,
        });
      } else if (targetSeatNumber !== undefined) {
        onAssignGuestToTable(selectedGuestForModal.id, targetTableId, targetSeatNumber);
      } else {
        onAssignGuestToTable(selectedGuestForModal.id, targetTableId);
      }
      setSelectedGuestForModal(null);
      setSelectedMemberForModal(null);
      setTargetTableId('');
      setTargetSeatNumber(undefined);
    }
  };

  const openQuickAssignModal = (
    guest: InvitationCodeDTO,
    memberTarget?: { memberId: string; displayName: string }
  ) => {
    setSelectedGuestForModal(guest);
    setSelectedMemberForModal(memberTarget ?? null);
    setTargetSeatNumber(undefined);
    const needed = memberTarget ? 1 : getGuestPartySize(guest);
    const fitting = guestTables.find(
      (t) => t.capacity - getGuestsHeadcount(t.invitationCodes || [], t.id) >= needed
    );
    if (fitting) {
      setTargetTableId(fitting.id);
    } else {
      setTargetTableId('');
    }
  };

  const openHouseholdModal = (group: HouseholdGroupItem) => {
    setSelectedHouseholdForModal(group);
    const needed = getGuestsHeadcount(group.members);
    const firstFittingTable = guestTables.find(
      (t) => t.capacity - getGuestsHeadcount(t.invitationCodes || [], t.id) >= needed
    );
    setTargetHouseholdTableId(firstFittingTable ? firstFittingTable.id : '');
  };

  const handleHouseholdAssignSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedHouseholdForModal || !targetHouseholdTableId) return;

    const guestIds = selectedHouseholdForModal.members.map((m) => m.id);
    if (onAssignGuestsToTable) {
      await onAssignGuestsToTable(guestIds, targetHouseholdTableId);
    } else {
      for (const guestId of guestIds) {
        onAssignGuestToTable(guestId, targetHouseholdTableId);
      }
    }

    setSelectedHouseholdForModal(null);
    setTargetHouseholdTableId('');
  };

  const toggleGuestExpanded = (guestId: string, currentlyExpanded: boolean) => {
    setExpandedGuestIds((prev) => ({
      ...prev,
      [guestId]: !currentlyExpanded,
    }));
  };

  const renderExpandableMemberRows = (guest: InvitationCodeDTO) => {
    const progress = getHouseholdSeatingProgress(guest);
    if (progress.members.length <= 1) return null;

    const hasRealMembers = progress.members.some((m) => Boolean(m.memberId));
    if (!hasRealMembers) return null;

    return (
      <div
        id={`guest-member-rows-${guest.id}`}
        data-testid={`guest-member-rows-${guest.id}`}
        className="mt-2 pt-2 border-t border-gray-200 dark:border-gray-700 space-y-1.5"
        role="list"
        aria-label={`${getSeatingPartyDisplaySummary(guest).leadName} household attendees`}
      >
        {progress.members.map((member) => {
          const isSeated = Boolean(member.tableId);
          const memberLabel =
            member.role?.toLowerCase() === 'child' &&
            !member.attendeeName.toLowerCase().includes('(child)')
              ? `${member.attendeeName} (Child)`
              : member.attendeeName;
          const seatTableName = member.tableId
            ? tableNameById.get(member.tableId) || 'Assigned Table'
            : null;
          const seatLocationLabel = seatTableName
            ? member.explicitSeatNumber
              ? `${seatTableName}, Seat ${member.explicitSeatNumber}`
              : seatTableName
            : null;
          const isMemberPointerDragged =
            activePointerDrag?.isDragging &&
            activePointerDrag.payload.kind === 'member' &&
            activePointerDrag.payload.guestId === guest.id &&
            activePointerDrag.payload.memberId === member.memberId;

          if (isSeated) {
            return (
              <div
                key={member.memberId || member.attendeeName}
                role="listitem"
                data-testid="seated-member-subrow"
                className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-gray-100/80 dark:bg-gray-800/60 text-gray-700 dark:text-gray-200"
              >
                <div className="min-w-0 flex items-center gap-1.5">
                  <svg
                    className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2.5}
                      d="M5 13l4 4L19 7"
                    />
                  </svg>
                  <span className="text-[11px] font-medium truncate">{memberLabel}</span>
                </div>
                {seatLocationLabel && (
                  <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-gray-200/80 dark:bg-gray-700 text-gray-700 dark:text-gray-200 shrink-0">
                    {seatLocationLabel}
                  </span>
                )}
              </div>
            );
          }

          return (
            <div
              key={member.memberId || member.attendeeName}
              role="listitem"
              data-testid="unseated-member-subrow"
              draggable={Boolean(member.memberId)}
              onDragStart={(e) => {
                if (member.memberId) {
                  handleMemberDragStart(e, guest.id, member.memberId);
                }
              }}
              onPointerDown={(e) => {
                if (member.memberId) {
                  handleMemberPointerDown(e, guest, member.memberId, member.attendeeName);
                }
              }}
              onPointerMove={handleCardPointerMove}
              onPointerUp={handleCardPointerUp}
              onPointerCancel={handleCardPointerCancel}
              className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 hover:border-primary/60 cursor-grab active:cursor-grabbing select-none touch-none transition-colors ${
                isMemberPointerDragged ? 'opacity-50 ring-2 ring-primary' : ''
              }`}
            >
              <div className="min-w-0 flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="text-muted-text text-xs leading-none select-none shrink-0"
                >
                  ⋮⋮
                </span>
                <span className="text-[11px] font-semibold text-gray-800 dark:text-gray-100 truncate">
                  {memberLabel}
                </span>
              </div>
              {member.memberId && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openQuickAssignModal(guest, {
                      memberId: member.memberId!,
                      displayName: member.attendeeName,
                    });
                  }}
                  className="min-h-[28px] text-[10px] font-medium px-2 py-0.5 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 hover:bg-primary hover:text-white hover:border-primary text-gray-700 dark:text-gray-200 rounded transition-colors shrink-0"
                  aria-label={`Assign ${member.attendeeName} to table`}
                >
                  Assign
                </button>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const renderGuestBadges = (guest: InvitationCodeDTO) => {
    const status = getGuestAttendanceStatus(guest);
    const progress = getHouseholdSeatingProgress(guest);
    const {
      leadName,
      companionNames: partyCompanionNames,
      dietaryBadges,
      dietaryNotesSummary,
    } = getSeatingPartyDisplaySummary(guest);
    const partySize = getGuestPartySize(guest);
    const plusOneCount = getAttendingPlusOneCount(guest);
    const plusOneNames = getGuestPlusOneNamesList(guest);
    const companions = partySize > 1 ? partyCompanionNames : [];
    const companionNames = formatGuestPlusOneNames(guest);
    const companionSummary =
      companions.length > 0
        ? companions.join(', ')
        : companionNames ||
          (plusOneNames.length > 0
            ? plusOneNames.join(', ')
            : plusOneCount > 0
              ? `${plusOneCount} guest${plusOneCount === 1 ? '' : 's'}`
              : '');
    const mealSelections = formatGuestMealSelections(guest);
    const customAnswers = formatGuestCustomAnswers(guest);

    return (
      <div className="space-y-1 pt-0.5">
        {companionSummary && (
          <p
            data-testid="guest-plus-one-names"
            className="text-[10px] font-medium text-indigo-800 dark:text-indigo-200 truncate"
          >
            +1: {companionSummary}
          </p>
        )}
        <div className="flex flex-wrap gap-1">
          <span
            data-testid="guest-chair-count-badge"
            className="text-[9px] px-1.5 py-0.5 rounded-full font-semibold bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-600"
          >
            {partySize} {partySize === 1 ? 'chair' : 'chairs'}
          </span>

          <span
            data-testid="guest-rsvp-badge"
            className={`text-[9px] px-1.5 py-0.5 rounded-full font-medium border ${
              status === 'attending'
                ? 'bg-green-50 text-green-800 border-green-300 dark:bg-green-950/70 dark:text-green-200 dark:border-green-800'
                : 'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800'
            }`}
          >
            {status === 'attending' ? 'Attending' : 'Pending'}
          </span>

          {progress.isPartiallySeated && (
            <span
              data-testid="guest-partial-seating-badge"
              className="text-[9px] px-1.5 py-0.5 rounded-full font-semibold bg-purple-100 text-purple-900 dark:bg-purple-900/70 dark:text-purple-100 border border-purple-300 dark:border-purple-700"
            >
              {progress.seatedCount} of {progress.totalCount} seated
            </span>
          )}

          {partySize > 1 && (
            <span
              data-testid="guest-party-size-badge"
              title={`Party of ${partySize}: ${[leadName, ...companions].join(', ')}`}
              className="text-[9px] px-1.5 py-0.5 rounded-full bg-sky-50 text-sky-800 dark:bg-sky-950/70 dark:text-sky-200 border border-sky-300 dark:border-sky-800 font-semibold"
            >
              +{partySize - 1} ({partySize} seats)
            </span>
          )}

          {guest.partyGroup && (
            <span
              data-testid="guest-party-group-badge"
              className="text-[9px] px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800 font-medium"
            >
              {guest.partyGroup}
            </span>
          )}

          {dietaryBadges.map((badge) => (
            <span
              key={badge.category}
              data-testid="guest-dietary-badge"
              title={dietaryNotesSummary ? `${badge.label}: ${dietaryNotesSummary}` : badge.label}
              className="text-[9px] px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-800 font-semibold"
            >
              🍽️ {badge.shortLabel}
            </span>
          ))}

          {guest.partyTags &&
            guest.partyTags
              .filter((tag) => tag.trim().toLowerCase() !== ADDRESS_COLLECTION_TAG)
              .map((tag) => (
                <span
                  key={tag}
                  className="text-[9px] px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200 border border-blue-200 dark:border-blue-800 font-medium"
                >
                  #{tag}
                </span>
              ))}
        </div>
        {mealSelections && (
          <p
            data-testid="guest-meal-selections"
            className="text-[10px] text-indigo-800 dark:text-indigo-200 truncate"
            title={mealSelections}
          >
            Meals: {mealSelections}
          </p>
        )}
        {customAnswers && (
          <p
            data-testid="guest-custom-answers"
            className="text-[10px] text-sky-800 dark:text-sky-200 truncate"
            title={customAnswers}
          >
            Responses: {customAnswers}
          </p>
        )}
      </div>
    );
  };

  const hasActiveFilters =
    rsvpFilter !== 'all' || partyGroupFilter !== 'all' || partyTagFilter !== 'all';

  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-4 shadow-sm flex flex-col h-full">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h2 className="text-base font-bold text-gray-900 dark:text-gray-100">Unassigned Guests</h2>
          <p className="text-xs text-gray-600 dark:text-gray-300">
            {unassignedHeadcount} guest{unassignedHeadcount === 1 ? '' : 's'} waiting for seating
          </p>
        </div>
        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200 border border-red-200 dark:border-red-800">
          {unassignedHeadcount} unassigned
        </span>
      </div>

      {/* Search Filter Input */}
      <div className="mb-2.5">
        <label htmlFor="unassigned-search" className="sr-only">
          Search unassigned guests
        </label>
        <Input
          id="unassigned-search"
          type="text"
          sizeVariant="compact"
          value={currentSearchQuery}
          onChange={(e) => handleSearchChange(e.target.value)}
          placeholder="Filter by guest name or code..."
          className="!text-xs"
        />
      </div>

      {/* RSVP, Party Group, and Party Tags Filters */}
      <div className="grid grid-cols-1 gap-2 mb-3">
        <div>
          <label
            htmlFor="unassigned-rsvp-filter"
            className="block text-[11px] font-medium text-gray-700 dark:text-gray-200 mb-0.5"
          >
            RSVP Status
          </label>
          <select
            id="unassigned-rsvp-filter"
            value={rsvpFilter}
            onChange={(e) => setRsvpFilter(e.target.value as RsvpFilterValue)}
            className="w-full min-h-[30px] px-2.5 py-1 text-xs rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-primary outline-none"
          >
            <option value="all">All Eligible</option>
            <option value="attending">Attending</option>
            <option value="pending">Pending</option>
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              htmlFor="unassigned-party-group-filter"
              className="block text-[11px] font-medium text-gray-700 dark:text-gray-200 mb-0.5"
            >
              Party Group
            </label>
            <select
              id="unassigned-party-group-filter"
              value={partyGroupFilter}
              onChange={(e) => setPartyGroupFilter(e.target.value)}
              className="w-full min-h-[30px] px-2 py-1 text-xs rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-primary outline-none"
            >
              <option value="all">All Groups</option>
              {partyGroupOptions.map((group) => (
                <option key={group} value={group}>
                  {group}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="unassigned-party-tag-filter"
              className="block text-[11px] font-medium text-gray-700 dark:text-gray-200 mb-0.5"
            >
              Party Tag
            </label>
            <select
              id="unassigned-party-tag-filter"
              value={partyTagFilter}
              onChange={(e) => setPartyTagFilter(e.target.value)}
              className="w-full min-h-[30px] px-2 py-1 text-xs rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-primary outline-none"
            >
              <option value="all">All Tags</option>
              {partyTagOptions.map((tag) => (
                <option key={tag} value={tag}>
                  #{tag}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Guest & Household Card List */}
      <div
        role={displayItems.length > 0 ? 'list' : undefined}
        aria-label={displayItems.length > 0 ? 'Unassigned guests' : undefined}
        className="flex-1 overflow-y-auto space-y-2 pr-1 max-h-[500px]"
      >
        {displayItems.length === 0 ? (
          <div className="text-center py-8 text-[var(--color-muted-text,#4b5563)] text-xs italic">
            {currentSearchQuery.trim()
              ? `No unassigned guests match "${currentSearchQuery.trim()}".`
              : hasActiveFilters && eligibleGuests.length > 0
                ? 'No unassigned guests match the selected filters.'
                : 'All guests have been assigned to tables!'}
          </div>
        ) : (
          displayItems.map((item) => {
            if (item.kind === 'household') {
              const memberIds = item.members.map((m) => m.id);
              const householdHeadcount = getGuestsHeadcount(item.members);
              return (
                <div
                  key={item.key}
                  role="listitem"
                  data-testid="household-group-card"
                  className="p-2.5 bg-purple-50/50 dark:bg-purple-950/20 border border-purple-200 dark:border-purple-800 rounded-lg space-y-2 shadow-xs"
                >
                  <div
                    draggable
                    onDragStart={(e) => handleHouseholdDragStart(e, memberIds)}
                    onPointerDown={(e) => handleHouseholdPointerDown(e, item.householdName, memberIds)}
                    onPointerMove={handleCardPointerMove}
                    onPointerUp={handleCardPointerUp}
                    onPointerCancel={handleCardPointerCancel}
                    className="flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing select-none touch-none"
                  >
                    <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                      <span
                        data-testid="unassigned-household-badge"
                        className="text-xs font-bold px-2 py-0.5 rounded bg-purple-100 text-purple-900 dark:bg-purple-900/70 dark:text-purple-100"
                      >
                        🏠 {item.householdName}
                      </span>
                      <span className="text-[11px] font-medium text-purple-800 dark:text-purple-200">
                        ({householdHeadcount} guests)
                      </span>
                    </div>

                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => openHouseholdModal(item)}
                      srContext={`for ${item.householdName} (${householdHeadcount} guests)`}
                      style={
                        {
                          '--btn-primary-bg': '#7e22ce',
                          '--btn-primary-hover-bg': '#6b21a8',
                          '--btn-primary-text': '#ffffff',
                          borderRadius: '0.25rem',
                          fontWeight: 600,
                        } as React.CSSProperties
                      }
                      className="!h-auto min-h-[28px] !px-2.5 !py-1 !text-[11px] shrink-0"
                    >
                      Seat Household
                    </Button>
                  </div>

                  <div
                    role="list"
                    aria-label={`${item.householdName} household members`}
                    className="space-y-1.5 pl-2 border-l-2 border-purple-200 dark:border-purple-700"
                  >
                    {item.members.map((guest) => {
                      const isBeingPointerDragged =
                        activePointerDrag?.isDragging &&
                        activePointerDrag.payload.kind === 'guest' &&
                        activePointerDrag.payload.guestId === guest.id;
                      const progress = getHouseholdSeatingProgress(guest);
                      const canExpandMembers =
                        progress.members.length > 1 &&
                        progress.members.some((m) => Boolean(m.memberId));
                      const isExpanded =
                        expandedGuestIds[guest.id] ?? progress.isPartiallySeated;
                      const leadName = getSeatingPartyDisplaySummary(guest).leadName;
                      return (
                        <div
                          key={guest.id}
                          role="listitem"
                          draggable
                          onDragStart={(e) => handleDragStart(e, guest.id)}
                          onPointerDown={(e) => handleCardPointerDown(e, guest)}
                          onPointerMove={handleCardPointerMove}
                          onPointerUp={handleCardPointerUp}
                          onPointerCancel={handleCardPointerCancel}
                          className={`p-2 bg-white dark:bg-gray-900/70 border border-gray-200 dark:border-gray-700 rounded-md cursor-grab active:cursor-grabbing select-none touch-none ${
                            isBeingPointerDragged ? 'opacity-50 ring-2 ring-primary' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 pr-1 space-y-0.5">
                              <p className="text-xs font-semibold text-gray-800 dark:text-gray-200 truncate">
                                {leadName}
                              </p>
                              <p className="text-[10px] font-mono text-gray-600 dark:text-gray-300">
                                Code: {guest.code}
                              </p>
                              {renderGuestBadges(guest)}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {canExpandMembers && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleGuestExpanded(guest.id, isExpanded);
                                  }}
                                  aria-expanded={isExpanded}
                                  aria-controls={`guest-member-rows-${guest.id}`}
                                  aria-label={`${isExpanded ? 'Collapse' : 'Expand'} members for ${leadName}`}
                                  data-testid={`expand-members-btn-${guest.id}`}
                                  className="min-h-[28px] min-w-[28px] inline-flex items-center justify-center rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                                >
                                  <svg
                                    className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                                    fill="none"
                                    viewBox="0 0 24 24"
                                    stroke="currentColor"
                                    aria-hidden="true"
                                  >
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                  </svg>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openQuickAssignModal(guest)}
                                className="min-h-[28px] text-[11px] font-medium px-2.5 py-1 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 hover:bg-primary hover:text-white hover:border-primary text-gray-700 dark:text-gray-200 rounded transition-colors shrink-0"
                                aria-label={`Assign ${leadName} to table`}
                              >
                                Assign
                              </button>
                            </div>
                          </div>
                          {canExpandMembers && isExpanded && renderExpandableMemberRows(guest)}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            }

            const { guest } = item;
            const isBeingPointerDragged =
              activePointerDrag?.isDragging &&
              activePointerDrag.payload.kind === 'guest' &&
              activePointerDrag.payload.guestId === guest.id;
            const progress = getHouseholdSeatingProgress(guest);
            const canExpandMembers =
              progress.members.length > 1 &&
              progress.members.some((m) => Boolean(m.memberId));
            const isExpanded = expandedGuestIds[guest.id] ?? progress.isPartiallySeated;
            const leadName = getSeatingPartyDisplaySummary(guest).leadName;
            return (
              <div
                key={guest.id}
                draggable
                onDragStart={(e) => handleDragStart(e, guest.id)}
                onPointerDown={(e) => handleCardPointerDown(e, guest)}
                onPointerMove={handleCardPointerMove}
                onPointerUp={handleCardPointerUp}
                onPointerCancel={handleCardPointerCancel}
                className={`group p-2.5 bg-gray-50 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700 hover:border-primary/50 dark:hover:border-primary/50 rounded-lg cursor-grab active:cursor-grabbing select-none touch-none transition-all shadow-xs hover:shadow-sm ${
                  isBeingPointerDragged ? 'opacity-50 ring-2 ring-primary' : ''
                }`}
                role="listitem"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 pr-1 space-y-0.5">
                    <p className="text-xs font-semibold text-gray-800 dark:text-gray-200 truncate flex items-center gap-1.5 flex-wrap">
                      <span>{leadName}</span>
                      {guest.householdName && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 font-normal rounded bg-purple-100 text-purple-900 dark:bg-purple-950/60 dark:text-purple-200"
                          data-testid="unassigned-household-badge"
                        >
                          🏠 {guest.householdName}
                        </span>
                      )}
                    </p>
                    <p className="text-[10px] font-mono text-gray-600 dark:text-gray-300">
                      Code: {guest.code}
                    </p>
                    {renderGuestBadges(guest)}
                  </div>

                  {/* Expand + Assign buttons for quick/accessible assignment */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    {canExpandMembers && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleGuestExpanded(guest.id, isExpanded);
                        }}
                        aria-expanded={isExpanded}
                        aria-controls={`guest-member-rows-${guest.id}`}
                        aria-label={`${isExpanded ? 'Collapse' : 'Expand'} members for ${leadName}`}
                        data-testid={`expand-members-btn-${guest.id}`}
                        className="min-h-[28px] min-w-[28px] inline-flex items-center justify-center rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                      >
                        <svg
                          className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                          aria-hidden="true"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                        </svg>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openQuickAssignModal(guest)}
                      className="min-h-[28px] text-[11px] font-medium px-2.5 py-1 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 hover:bg-primary hover:text-white hover:border-primary text-gray-700 dark:text-gray-200 rounded transition-colors shrink-0"
                      aria-label={`Assign ${leadName} to table`}
                    >
                      Assign
                    </button>
                  </div>
                </div>
                {canExpandMembers && isExpanded && renderExpandableMemberRows(guest)}
              </div>
            );
          })
        )}
      </div>

      {/* Auto-Assign All Action Section */}
      {eligibleGuests.length > 0 && (
        <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-700">
          <fieldset className="border-0 p-0 m-0 min-w-0">
            <legend className="sr-only">Auto-assign options</legend>
            <label
              htmlFor="auto-assign-include-pending"
              className="flex items-center gap-2 min-h-[28px] mb-1 text-xs text-gray-700 dark:text-gray-200 cursor-pointer select-none"
            >
              <input
                id="auto-assign-include-pending"
                type="checkbox"
                checked={includePending}
                onChange={(e) => setIncludePending(e.target.checked)}
                className="w-4 h-4 rounded border-gray-300 dark:border-gray-600 text-primary focus:ring-primary"
              />
              <span>Include pending RSVPs in auto-assign</span>
            </label>

            <label
              htmlFor="auto-assign-keep-households-intact"
              className="flex items-center gap-2 min-h-[28px] mb-2 text-xs text-gray-700 dark:text-gray-200 cursor-pointer select-none"
            >
              <input
                id="auto-assign-keep-households-intact"
                type="checkbox"
                checked={keepHouseholdsIntact}
                onChange={(e) => setKeepHouseholdsIntact(e.target.checked)}
                className="w-4 h-4 rounded border-gray-300 dark:border-gray-600 text-primary focus:ring-primary"
              />
              <span>Keep households intact (skip if split required)</span>
            </label>
          </fieldset>

          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={handleAutoAssignAll}
            disabled={isAutoAssigning}
            className="w-full justify-center flex items-center gap-1.5 font-medium shadow-xs"
          >
            {isAutoAssigning ? (
              <>
                <span
                  aria-hidden="true"
                  className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"
                />
                <span>Auto-Assigning...</span>
              </>
            ) : (
              <>
                <svg
                  className="w-3.5 h-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  aria-hidden="true"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                </svg>
                <span>Auto-Assign All</span>
              </>
            )}
          </Button>
        </div>
      )}

      {/* Accessible Click-to-Assign Individual Dialog */}
      <Dialog
        isOpen={Boolean(selectedGuestForModal)}
        onClose={() => {
          setSelectedGuestForModal(null);
          setSelectedMemberForModal(null);
          setTargetTableId('');
          setTargetSeatNumber(undefined);
        }}
        title={
          selectedMemberForModal
            ? `Assign ${selectedMemberForModal.displayName}`
            : selectedGuestForModal
              ? `Assign ${selectedGuestForModal.guestName}`
              : undefined
        }
        className="max-w-sm w-full"
      >
        <form onSubmit={handleQuickAssignSubmit} className="space-y-3">
          <div>
            <label htmlFor="quick-assign-table-select" className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
              Select Reception Table
            </label>
            <select
              id="quick-assign-table-select"
              value={targetTableId}
              onChange={(e) => {
                setTargetTableId(e.target.value);
                setTargetSeatNumber(undefined);
              }}
              className="w-full min-h-[32px] px-3 py-1.5 text-xs rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
            >
              {guestTables.map((t) => {
                const seated = getGuestsHeadcount(t.invitationCodes || [], t.id);
                const needed = selectedMemberForModal
                  ? 1
                  : selectedGuestForModal
                    ? getGuestPartySize(selectedGuestForModal)
                    : 1;
                const openSeats = t.capacity - seated;
                const isFull = openSeats <= 0;
                const insufficient = !isFull && openSeats < needed;
                return (
                  <option key={t.id} value={t.id} disabled={isFull || insufficient}>
                    {t.name} ({seated}/{t.capacity} seats
                    {isFull ? ' - FULL' : insufficient ? ` - needs ${needed} seats` : ''})
                  </option>
                );
              })}
            </select>
          </div>

          <div>
            <label htmlFor="unassigned-seat-select" className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
              Select Seat (Optional)
            </label>
            <select
              id="unassigned-seat-select"
              value={targetSeatNumber ?? ''}
              onChange={(e) => setTargetSeatNumber(e.target.value ? parseInt(e.target.value, 10) : undefined)}
              className="w-full min-h-[32px] px-3 py-1.5 text-xs rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
            >
              <option value="">Any available seat</option>
              {(() => {
                const selTable = guestTables.find((t) => t.id === targetTableId);
                if (!selTable) return null;
                const resolvedSeatMap = resolveDetailedSeatAssignments(
                  selTable.invitationCodes,
                  selTable.capacity,
                  selTable.id
                );
                return Array.from({ length: selTable.capacity }, (_, idx) => idx + 1).map((seatNum) => {
                  const occ = resolvedSeatMap.get(seatNum);
                  return (
                    <option key={seatNum} value={seatNum} disabled={Boolean(occ)}>
                      Seat {seatNum} {occ ? `(${occ.displayName})` : '(Empty)'}
                    </option>
                  );
                });
              })()}
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setSelectedGuestForModal(null);
                setSelectedMemberForModal(null);
                setTargetTableId('');
                setTargetSeatNumber(undefined);
              }}
              className="min-h-[30px] px-3 py-1.5 text-xs border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!targetTableId}
              className="min-h-[30px] px-3 py-1.5 text-xs bg-primary text-white font-medium rounded-lg hover:bg-primary/90 disabled:opacity-50"
            >
              Confirm Assignment
            </button>
          </div>
        </form>
      </Dialog>

      {/* Accessible Household Batch Assignment Dialog */}
      <Dialog
        isOpen={Boolean(selectedHouseholdForModal)}
        onClose={() => {
          setSelectedHouseholdForModal(null);
          setTargetHouseholdTableId('');
        }}
        title={
          selectedHouseholdForModal
            ? `Seat ${selectedHouseholdForModal.householdName} Household (${getGuestsHeadcount(selectedHouseholdForModal.members)} guests)`
            : undefined
        }
        className="max-w-sm w-full"
      >
        {selectedHouseholdForModal && (() => {
          const neededSeats = getGuestsHeadcount(selectedHouseholdForModal.members);
          return (
            <form onSubmit={handleHouseholdAssignSubmit} className="space-y-3">
              <p className="text-xs text-gray-600 dark:text-gray-300">
                Members: {selectedHouseholdForModal.members.map((m) => m.guestName).join(', ')}
              </p>

              <div>
                <label
                  htmlFor="household-assign-table-select"
                  className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1"
                >
                  Select Table with {neededSeats}+ Open Seats
                </label>
                <select
                  id="household-assign-table-select"
                  value={targetHouseholdTableId}
                  onChange={(e) => setTargetHouseholdTableId(e.target.value)}
                  className="w-full min-h-[32px] px-3 py-1.5 text-xs rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
                >
                  <option value="" disabled>
                    Select a table...
                  </option>
                  {guestTables.map((t) => {
                    const seated = getGuestsHeadcount(t.invitationCodes || [], t.id);
                    const openSeats = t.capacity - seated;
                    const fits = openSeats >= neededSeats;
                    return (
                      <option key={t.id} value={t.id} disabled={!fits}>
                        {t.name} ({openSeats} open of {t.capacity}{fits ? '' : ' - insufficient space'})
                      </option>
                    );
                  })}
                </select>
              </div>

              {!targetHouseholdTableId && (
                <p className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 rounded p-2">
                  No single table currently has {neededSeats} open seats.
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedHouseholdForModal(null);
                    setTargetHouseholdTableId('');
                  }}
                  className="min-h-[30px] px-3 py-1.5 text-xs border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!targetHouseholdTableId}
                  className="min-h-[30px] px-3 py-1.5 text-xs bg-primary text-white font-medium rounded-lg hover:bg-primary/90 disabled:opacity-50"
                >
                  Confirm Household Seating
                </button>
              </div>
            </form>
          );
        })()}
      </Dialog>

      {/* Floating Cross-Panel Pointer Drag Chip */}
      {activePointerDrag?.isDragging && (
        <div
          data-testid="guest-drag-chip"
          aria-hidden="true"
          className="fixed pointer-events-none z-50 px-3 py-1.5 rounded-full bg-primary text-white text-xs font-semibold shadow-lg flex items-center gap-1.5 -translate-x-1/2 -translate-y-1/2"
          style={{
            left: `${activePointerDrag.clientX}px`,
            top: `${activePointerDrag.clientY}px`,
          }}
        >
          <span>{activePointerDrag.payload.label}</span>
        </div>
      )}
    </div>
  );
});
