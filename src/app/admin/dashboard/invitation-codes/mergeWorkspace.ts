import {
  OPEN_PLUS_ONE_PLACEHOLDER,
  deriveHouseholdMembersFromInvitation,
  isPlaceholderPlusOneName,
  type HouseholdMemberDTO,
  type HouseholdMemberRole,
  type InvitationCodeDTO,
  type MergeInvitationCodesPreviewResult,
  type MergeMemberResolutionInput,
  type MergePreviewMemberItem,
} from '@/features/registry';

type MergePreviewConflictItem = MergeInvitationCodesPreviewResult['rsvpConflicts'][number];

interface MergePairTargetCandidate {
  id: string;
  fullName: string;
  role: HouseholdMemberRole;
  email?: string | null;
  isFromPrimary: boolean;
  invitationCode: string;
}

interface IndexedKeptCandidate {
  candidate: MergePairTargetCandidate;
  index: number;
}

interface ComputeMergeWorkspaceParams {
  selectedGuests: InvitationCodeDTO[];
  resolvedPrimaryMergeId: string;
  mergeDryRunPreview: MergeInvitationCodesPreviewResult | null;
  customMemberResolutions: Record<string, MergeMemberResolutionInput>;
  targetTableIdOverride: string | null | undefined;
  addressSourceIdOverride: string | null | undefined;
  contactSourceIdOverride: string | null | undefined;
}

const formatPostalBlock = (rec: InvitationCodeDTO): string =>
  [
    rec.addressLine1,
    rec.addressLine2,
    rec.city,
    [rec.state, rec.zipCode].filter(Boolean).join(' '),
    rec.country,
  ]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(', ');

export function computeMergeWorkspace({
  selectedGuests,
  resolvedPrimaryMergeId,
  mergeDryRunPreview,
  customMemberResolutions,
  targetTableIdOverride,
  addressSourceIdOverride,
  contactSourceIdOverride,
}: ComputeMergeWorkspaceParams) {
  if (selectedGuests.length < 2 || !resolvedPrimaryMergeId) return null;
  const localPrimary = selectedGuests.find((g) => g.id === resolvedPrimaryMergeId);
  if (!localPrimary) return null;
  const localSecondaries = selectedGuests.filter((g) => g.id !== resolvedPrimaryMergeId);

  const previewMatchesSelection =
    Boolean(mergeDryRunPreview) &&
    mergeDryRunPreview!.primaryId === resolvedPrimaryMergeId &&
    mergeDryRunPreview!.secondaryIds.length === localSecondaries.length;

  const previewMemberById = new Map<string, MergePreviewMemberItem>();
  const previewPrimaryItems: MergePreviewMemberItem[] = [];
  const previewMembersByInvitationId = new Map<string, MergePreviewMemberItem[]>();

  if (previewMatchesSelection && mergeDryRunPreview?.members) {
    for (const m of mergeDryRunPreview.members) {
      previewMemberById.set(m.id, m);
      if (m.isFromPrimary) {
        previewPrimaryItems.push(m);
      }
      let invMembers = previewMembersByInvitationId.get(m.invitationCodeId);
      if (!invMembers) {
        invMembers = [];
        previewMembersByInvitationId.set(m.invitationCodeId, invMembers);
      }
      invMembers.push(m);
    }
  }

  const mapPreviewMemberToHouseholdDto = (
    m: MergePreviewMemberItem,
    idx: number
  ): HouseholdMemberDTO => ({
    id: m.id,
    invitationCodeId: m.invitationCodeId,
    fullName: m.fullName,
    firstName: m.firstName ?? '',
    lastName: m.lastName ?? '',
    role: m.role,
    email: m.email,
    phone: m.phone,
    dietaryNotes: m.dietaryNotes,
    tags: [],
    displayOrder: idx,
    seatNumber: m.sourceSeatNumber,
  });

  const primaryMembers: HouseholdMemberDTO[] = previewMatchesSelection
    ? previewPrimaryItems.map(mapPreviewMemberToHouseholdDto)
    : deriveHouseholdMembersFromInvitation(localPrimary);

  const secondaryEntries = localSecondaries.map((sec) => {
    const serverSecMembers = previewMatchesSelection
      ? (previewMembersByInvitationId.get(sec.id) ?? [])
      : [];
    const members: HouseholdMemberDTO[] =
      serverSecMembers.length > 0
        ? serverSecMembers.map(mapPreviewMemberToHouseholdDto)
        : deriveHouseholdMembersFromInvitation(sec);
    return {
      invitation: sec,
      members,
    };
  });

  const serverConflicts = previewMatchesSelection
    ? (mergeDryRunPreview?.rsvpConflicts ?? [])
    : [];

  const rsvpConflictsByMemberPair = new Map<string, Map<string, MergePreviewConflictItem[]>>();
  for (const conflict of serverConflicts) {
    let byPrimary = rsvpConflictsByMemberPair.get(conflict.secondaryMemberId);
    if (!byPrimary) {
      byPrimary = new Map<string, MergePreviewConflictItem[]>();
      rsvpConflictsByMemberPair.set(conflict.secondaryMemberId, byPrimary);
    }
    let pairConflicts = byPrimary.get(conflict.primaryMemberId);
    if (!pairConflicts) {
      pairConflicts = [];
      byPrimary.set(conflict.primaryMemberId, pairConflicts);
    }
    pairConflicts.push(conflict);
  }

  const resolvedResolutions: MergeMemberResolutionInput[] = [];
  const resolutionByMemberId = new Map<string, MergeMemberResolutionInput>();
  const keptCandidates: MergePairTargetCandidate[] = [];
  const keptCandidateIds = new Set<string>();
  const keptCandidateIndexById = new Map<string, number>();
  const firstCandidateByNormName = new Map<string, IndexedKeptCandidate>();
  const firstCandidateByNormEmail = new Map<string, IndexedKeptCandidate>();

  const addKeptCandidate = (candidate: MergePairTargetCandidate) => {
    const index = keptCandidates.length;
    keptCandidates.push(candidate);
    keptCandidateIds.add(candidate.id);
    if (!keptCandidateIndexById.has(candidate.id)) {
      keptCandidateIndexById.set(candidate.id, index);
    }
    const candName = !isPlaceholderPlusOneName(candidate.fullName)
      ? candidate.fullName.trim().toLowerCase()
      : '';
    if (candName && !firstCandidateByNormName.has(candName)) {
      firstCandidateByNormName.set(candName, { candidate, index });
    }
    const candEmail = (candidate.email ?? '').trim().toLowerCase();
    if (candEmail && !firstCandidateByNormEmail.has(candEmail)) {
      firstCandidateByNormEmail.set(candEmail, { candidate, index });
    }
  };

  primaryMembers.forEach((pm, idx) => {
    const isPrimaryHost = idx === 0 && pm.role === 'PRIMARY';
    const custom = isPrimaryHost ? undefined : customMemberResolutions[pm.id];
    const serverMember = previewMemberById.get(pm.id);
    const effectiveAction: 'keep' | 'drop' = isPrimaryHost
      ? 'keep'
      : custom?.action === 'drop'
        ? 'drop'
        : !custom && serverMember?.suggestedAction === 'drop'
          ? 'drop'
          : 'keep';
    const effectiveRole: HouseholdMemberRole = isPrimaryHost
      ? 'PRIMARY'
      : custom?.role && custom.role !== 'PRIMARY'
        ? custom.role
        : serverMember?.suggestedRole && serverMember.suggestedRole !== 'PRIMARY'
          ? serverMember.suggestedRole
          : pm.role === 'PRIMARY'
            ? 'PARTNER'
            : pm.role;

    if (!isPrimaryHost && (custom || effectiveAction === 'drop')) {
      const res: MergeMemberResolutionInput =
        effectiveAction === 'drop'
          ? { sourceMemberId: pm.id, action: 'drop' }
          : { sourceMemberId: pm.id, action: 'keep', role: effectiveRole };
      resolvedResolutions.push(res);
      resolutionByMemberId.set(pm.id, res);
    }

    if (effectiveAction === 'keep') {
      addKeptCandidate({
        id: pm.id,
        fullName: pm.fullName,
        role: effectiveRole,
        email: pm.email,
        isFromPrimary: true,
        invitationCode: localPrimary.code,
      });
    }
  });

  const pairTargetLimitByMemberId = new Map<string, number>();

  for (const { invitation: secInv, members: secMembers } of secondaryEntries) {
    for (const sm of secMembers) {
      pairTargetLimitByMemberId.set(sm.id, keptCandidates.length);
      const defaultRole: HouseholdMemberRole =
        sm.role === 'PRIMARY' ? 'PARTNER' : sm.role;

      let resolved: MergeMemberResolutionInput;
      const custom = customMemberResolutions[sm.id];
      if (custom) {
        resolved = { ...custom };
      } else {
        const serverMember = previewMemberById.get(sm.id);
        if (serverMember) {
          if (serverMember.suggestedAction === 'drop') {
            resolved = { sourceMemberId: sm.id, action: 'drop' };
          } else if (serverMember.suggestedAction === 'pair') {
            resolved = {
              sourceMemberId: sm.id,
              action: 'pair',
              targetMemberId: serverMember.suggestedTargetMemberId,
            };
          } else {
            resolved = {
              sourceMemberId: sm.id,
              action: 'keep',
              role: serverMember.suggestedRole,
            };
          }
        } else {
          const normName = !isPlaceholderPlusOneName(sm.fullName)
            ? sm.fullName.trim().toLowerCase()
            : '';
          const normEmail = (sm.email ?? '').trim().toLowerCase();
          const nameMatch = normName ? firstCandidateByNormName.get(normName) : undefined;
          const emailMatch = normEmail ? firstCandidateByNormEmail.get(normEmail) : undefined;
          let matchingTarget: MergePairTargetCandidate | undefined;
          if (nameMatch && emailMatch) {
            matchingTarget =
              nameMatch.index <= emailMatch.index
                ? nameMatch.candidate
                : emailMatch.candidate;
          } else {
            matchingTarget = nameMatch?.candidate ?? emailMatch?.candidate;
          }
          if (matchingTarget) {
            resolved = {
              sourceMemberId: sm.id,
              action: 'pair',
              targetMemberId: matchingTarget.id,
            };
          } else {
            resolved = {
              sourceMemberId: sm.id,
              action: 'keep',
              role: defaultRole,
            };
          }
        }
      }

      // WCAG 4.1.2 / G108: guarantee every pair target matches a kept rendered option
      if (
        resolved.action === 'pair' &&
        (!resolved.targetMemberId || !keptCandidateIds.has(resolved.targetMemberId))
      ) {
        resolved = {
          sourceMemberId: sm.id,
          action: 'keep',
          role: defaultRole,
        };
      }

      // Initialize per-event conflict winners to defaultWinnerMemberId (WCAG G98)
      if (resolved.action === 'pair' && resolved.targetMemberId) {
        const matchingConflicts =
          rsvpConflictsByMemberPair.get(sm.id)?.get(resolved.targetMemberId) ?? [];
        if (matchingConflicts.length > 0) {
          const mergedWinners: Record<string, string> = {
            ...(resolved.rsvpWinners ?? {}),
          };
          delete mergedWinners['*'];
          for (const conflict of matchingConflicts) {
            if (!mergedWinners[conflict.subEventId]) {
              mergedWinners[conflict.subEventId] = conflict.defaultWinnerMemberId;
            }
          }
          resolved = {
            ...resolved,
            rsvpWinners: mergedWinners,
          };
        }
      }

      resolvedResolutions.push(resolved);
      resolutionByMemberId.set(sm.id, resolved);

      if (resolved.action === 'keep') {
        addKeptCandidate({
          id: sm.id,
          fullName: sm.fullName,
          role: resolved.role ?? defaultRole,
          email: sm.email,
          isFromPrimary: false,
          invitationCode: secInv.code,
        });
      }
    }
  }

  const pairedSourcesByTargetId = new Map<string, HouseholdMemberDTO[]>();
  for (const { members: secMembers } of secondaryEntries) {
    for (const sm of secMembers) {
      const res = resolutionByMemberId.get(sm.id);
      if (res?.action === 'pair' && res.targetMemberId) {
        const list = pairedSourcesByTargetId.get(res.targetMemberId) ?? [];
        list.push(sm);
        pairedSourcesByTargetId.set(res.targetMemberId, list);
      }
    }
  }

  const resolvePromotedMember = (
    member: HouseholdMemberDTO,
    baseRole: HouseholdMemberRole
  ): { fullName: string; role: HouseholdMemberRole; promotedFromName: string | null } => {
    const pairedSources = pairedSourcesByTargetId.get(member.id) ?? [];
    if (isPlaceholderPlusOneName(member.fullName)) {
      const namedSource = pairedSources.find((ps) => !isPlaceholderPlusOneName(ps.fullName));
      if (namedSource) {
        const promotedRole: HouseholdMemberRole =
          baseRole === 'PRIMARY'
            ? 'PRIMARY'
            : namedSource.role === 'PRIMARY'
              ? 'PARTNER'
              : namedSource.role !== 'PLUS_ONE'
                ? namedSource.role
                : baseRole;
        return {
          fullName: namedSource.fullName.trim(),
          role: promotedRole,
          promotedFromName: namedSource.fullName.trim(),
        };
      }
      return {
        fullName: OPEN_PLUS_ONE_PLACEHOLDER,
        role: baseRole,
        promotedFromName: null,
      };
    }
    return {
      fullName: member.fullName,
      role: baseRole,
      promotedFromName: null,
    };
  };

  const tableMap = new Map<string, { tableId: string; tableName: string; sourceGuestName: string }>();
  const serverTableNames = new Map<string, string>(
    (mergeDryRunPreview?.availableTables ?? []).map((t) => [
      t.id,
      `${t.name} (Cap ${t.capacity})`,
    ])
  );
  for (const rec of [localPrimary, ...localSecondaries]) {
    if (rec.tableId && !tableMap.has(rec.tableId)) {
      tableMap.set(rec.tableId, {
        tableId: rec.tableId,
        tableName: serverTableNames.get(rec.tableId) ?? `Table (${rec.tableId})`,
        sourceGuestName: rec.guestName,
      });
    }
  }
  if (previewMatchesSelection) {
    for (const t of mergeDryRunPreview?.availableTables ?? []) {
      if (!tableMap.has(t.id)) {
        tableMap.set(t.id, {
          tableId: t.id,
          tableName: `${t.name} (Cap ${t.capacity})`,
          sourceGuestName: 'Available Venue Table',
        });
      }
    }
  }
  const distinctGuestTables = new Set(
    [localPrimary, ...localSecondaries]
      .map((r) => r.tableId)
      .filter((tid): tid is string => Boolean(tid))
  );
  const candidateTables = Array.from(tableMap.values());
  const defaultTableId =
    (previewMatchesSelection ? mergeDryRunPreview?.resolvedTableId : undefined) ??
    localPrimary.tableId ??
    localSecondaries.find((s) => Boolean(s.tableId))?.tableId ??
    null;
  const selectedTableId =
    targetTableIdOverride !== undefined ? targetTableIdOverride : defaultTableId;
  const hasTableConflict = distinctGuestTables.size > 1;

  const allOrderedRecords = [localPrimary, ...localSecondaries];

  const defaultAddressSourceId =
    allOrderedRecords.find((rec) => Boolean(formatPostalBlock(rec)))?.id ??
    localPrimary.id;
  const selectedAddressSourceId =
    addressSourceIdOverride !== undefined
      ? addressSourceIdOverride
      : defaultAddressSourceId;

  const defaultContactSourceId =
    allOrderedRecords.find((rec) => Boolean(rec.email?.trim()))?.id ??
    localPrimary.id;
  const selectedContactSourceId =
    contactSourceIdOverride !== undefined
      ? contactSourceIdOverride
      : defaultContactSourceId;

  const resultingMembers: Array<{
    id: string;
    fullName: string;
    role: HouseholdMemberRole;
    note?: string;
  }> = [];

  primaryMembers.forEach((pm, idx) => {
    const pmRes = resolutionByMemberId.get(pm.id);
    if (idx > 0 && pmRes?.action === 'drop') {
      return;
    }
    const pairedSources = pairedSourcesByTargetId.get(pm.id) ?? [];
    const baseRole: HouseholdMemberRole =
      idx === 0 && pm.role === 'PRIMARY'
        ? 'PRIMARY'
        : (pmRes?.role ?? (pm.role === 'PRIMARY' ? 'PARTNER' : pm.role));
    const promoted = resolvePromotedMember(pm, baseRole);
    const pmPreview = previewMemberById.get(pm.id);
    const seatNote =
      pmPreview?.resolvedSeatNumber != null
        ? `Chair #${pmPreview.resolvedSeatNumber}${pmPreview.seatRemapped ? ' (remapped)' : ''}`
        : undefined;
    resultingMembers.push({
      id: pm.id,
      fullName: promoted.fullName,
      role: promoted.role,
      note:
        [
          promoted.promotedFromName
            ? `Promoted from paired guest (${promoted.promotedFromName})`
            : pairedSources.length > 0
              ? `Paired (${pairedSources.length} duplicate merged)`
              : null,
          seatNote,
        ]
          .filter(Boolean)
          .join(' • ') || undefined,
    });
  });

  for (const { members: secMembers } of secondaryEntries) {
    for (const sm of secMembers) {
      const res = resolutionByMemberId.get(sm.id);
      if (!res || res.action === 'keep') {
        const keptRole: HouseholdMemberRole =
          res?.role ?? (sm.role === 'PRIMARY' ? 'PARTNER' : sm.role);
        const promoted = resolvePromotedMember(sm, keptRole);
        const smPreview = previewMemberById.get(sm.id);
        const seatNote = smPreview?.crossTableCleared
          ? 'Cross-table seat cleared'
          : smPreview?.resolvedSeatNumber != null
            ? `Chair #${smPreview.resolvedSeatNumber}${smPreview.seatRemapped ? ' (remapped)' : ''}`
            : 'Added from secondary record';
        resultingMembers.push({
          id: sm.id,
          fullName: promoted.fullName,
          role: promoted.role,
          note: seatNote,
        });
      }
    }
  }

  return {
    primary: localPrimary,
    primaryMembers,
    secondaryEntries,
    allOrderedRecords,
    previewMatchesSelection,
    previewMemberById,
    keptCandidates,
    pairTargetLimitByMemberId,
    keptCandidateIndexById,
    pairedSourcesByTargetId,
    rsvpConflicts: serverConflicts,
    rsvpConflictsByMemberPair,
    resolvedResolutions,
    resolutionByMemberId,
    candidateTables,
    selectedTableId,
    hasTableConflict,
    selectedAddressSourceId,
    selectedContactSourceId,
    formatPostalBlock,
    resultingMembers,
  };
}
