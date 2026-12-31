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
import { createMockInvitationCode } from '@/testing/factories/registryFactory';
import { computeMergeWorkspace } from '../invitation-codes/mergeWorkspace';

type WorkspaceParams = Parameters<typeof computeMergeWorkspace>[0];

/**
 * Reference linear-scan implementation mirroring the pre-optimization algorithm
 * in InvitationCodesClient.tsx, used to assert exact behavioral parity.
 */
function computeMergeWorkspaceLinearReference({
  selectedGuests,
  resolvedPrimaryMergeId,
  mergeDryRunPreview,
  customMemberResolutions,
}: WorkspaceParams) {
  if (selectedGuests.length < 2 || !resolvedPrimaryMergeId) return null;
  const localPrimary = selectedGuests.find((g) => g.id === resolvedPrimaryMergeId);
  if (!localPrimary) return null;
  const localSecondaries = selectedGuests.filter((g) => g.id !== resolvedPrimaryMergeId);

  const previewMatchesSelection =
    Boolean(mergeDryRunPreview) &&
    mergeDryRunPreview!.primaryId === resolvedPrimaryMergeId &&
    mergeDryRunPreview!.secondaryIds.length === localSecondaries.length;

  const previewMemberById = new Map<string, MergePreviewMemberItem>(
    previewMatchesSelection
      ? (mergeDryRunPreview?.members ?? []).map((m) => [m.id, m])
      : []
  );

  const primaryMembers: HouseholdMemberDTO[] = previewMatchesSelection
    ? (mergeDryRunPreview?.members ?? [])
      .filter((m) => m.isFromPrimary)
      .map((m, idx) => ({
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
      }))
    : deriveHouseholdMembersFromInvitation(localPrimary);

  const secondaryEntries = localSecondaries.map((sec) => {
    const serverSecMembers = previewMatchesSelection
      ? (mergeDryRunPreview?.members ?? []).filter((m) => m.invitationCodeId === sec.id)
      : [];
    const members: HouseholdMemberDTO[] =
      serverSecMembers.length > 0
        ? serverSecMembers.map((m, idx) => ({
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
        }))
        : deriveHouseholdMembersFromInvitation(sec);
    return {
      invitation: sec,
      members,
    };
  });

  const serverConflicts = previewMatchesSelection
    ? (mergeDryRunPreview?.rsvpConflicts ?? [])
    : [];

  const resolvedResolutions: MergeMemberResolutionInput[] = [];
  const resolutionByMemberId = new Map<string, MergeMemberResolutionInput>();
  const keptCandidates: Array<{
    id: string;
    fullName: string;
    role: HouseholdMemberRole;
    email?: string | null;
    isFromPrimary: boolean;
    invitationCode: string;
  }> = [];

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
      keptCandidates.push({
        id: pm.id,
        fullName: pm.fullName,
        role: effectiveRole,
        email: pm.email,
        isFromPrimary: true,
        invitationCode: localPrimary.code,
      });
    }
  });

  const pairTargetsByMemberId = new Map<
    string,
    Array<{
      id: string;
      fullName: string;
      role: HouseholdMemberRole;
      email?: string | null;
      isFromPrimary: boolean;
      invitationCode: string;
    }>
  >();

  for (const { invitation: secInv, members: secMembers } of secondaryEntries) {
    for (const sm of secMembers) {
      const availableTargets = [...keptCandidates];
      pairTargetsByMemberId.set(sm.id, availableTargets);
      const availableTargetIds = new Set(availableTargets.map((t) => t.id));
      const defaultRole: HouseholdMemberRole = sm.role === 'PRIMARY' ? 'PARTNER' : sm.role;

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
          const matchingTarget = availableTargets.find((cand) => {
            const candName = !isPlaceholderPlusOneName(cand.fullName)
              ? cand.fullName.trim().toLowerCase()
              : '';
            const candEmail = (cand.email ?? '').trim().toLowerCase();
            return (
              (Boolean(normName) && normName === candName) ||
              (Boolean(normEmail) && normEmail === candEmail)
            );
          });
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

      if (
        resolved.action === 'pair' &&
        (!resolved.targetMemberId || !availableTargetIds.has(resolved.targetMemberId))
      ) {
        resolved = {
          sourceMemberId: sm.id,
          action: 'keep',
          role: defaultRole,
        };
      }

      if (resolved.action === 'pair' && resolved.targetMemberId) {
        const matchingConflicts = serverConflicts.filter(
          (c) => c.secondaryMemberId === sm.id && c.primaryMemberId === resolved.targetMemberId
        );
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
        keptCandidates.push({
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
    resolvedResolutions,
    pairTargetsByMemberId,
    pairedSourcesByTargetId,
    resultingMembers,
  };
}

function makeMember(
  overrides: Partial<HouseholdMemberDTO> & { id: string; invitationCodeId: string; fullName: string }
): HouseholdMemberDTO {
  return {
    firstName: '',
    lastName: '',
    role: 'PRIMARY',
    email: null,
    phone: null,
    dietaryNotes: null,
    tags: [],
    displayOrder: 0,
    seatNumber: null,
    ...overrides,
  };
}

function assertParity(params: WorkspaceParams) {
  const actual = computeMergeWorkspace(params);
  const expected = computeMergeWorkspaceLinearReference(params);

  if (expected === null) {
    expect(actual).toBeNull();
    return null;
  }

  expect(actual).not.toBeNull();
  const ws = actual!;

  expect(ws.resolvedResolutions).toEqual(expected.resolvedResolutions);
  expect(ws.resultingMembers).toEqual(expected.resultingMembers);

  expect(Array.from(ws.pairedSourcesByTargetId.entries())).toEqual(
    Array.from(expected.pairedSourcesByTargetId.entries())
  );

  for (const [memberId, expectedTargets] of expected.pairTargetsByMemberId.entries()) {
    const limit = ws.pairTargetLimitByMemberId.get(memberId) ?? 0;
    const actualTargets = ws.keptCandidates.slice(0, limit);
    expect(actualTargets).toEqual(expectedTargets);

    // Also verify O(1) target validity check matches linear .some()
    for (const candidate of ws.keptCandidates) {
      const idx = ws.keptCandidateIndexById.get(candidate.id);
      const isValidO1 = idx !== undefined && idx < limit;
      const isValidLinear = expectedTargets.some((t) => t.id === candidate.id);
      expect(isValidO1).toBe(isValidLinear);
    }
  }

  return ws;
}

describe('computeMergeWorkspace', () => {
  it('returns null when fewer than 2 guests are selected or primary id is missing', () => {
    const g1 = createMockInvitationCode({ id: 'inv-1', code: 'CODE-1', guestName: 'Alice' });
    expect(
      computeMergeWorkspace({
        selectedGuests: [g1],
        resolvedPrimaryMergeId: 'inv-1',
        mergeDryRunPreview: null,
        customMemberResolutions: {},
        targetTableIdOverride: undefined,
        addressSourceIdOverride: undefined,
        contactSourceIdOverride: undefined,
      })
    ).toBeNull();

    expect(
      computeMergeWorkspace({
        selectedGuests: [g1, createMockInvitationCode({ id: 'inv-2', code: 'CODE-2' })],
        resolvedPrimaryMergeId: 'non-existent',
        mergeDryRunPreview: null,
        customMemberResolutions: {},
        targetTableIdOverride: undefined,
        addressSourceIdOverride: undefined,
        contactSourceIdOverride: undefined,
      })
    ).toBeNull();
  });

  it('matches linear reference on duplicate names, duplicate emails, placeholder plus-ones, and tie-breaking', () => {
    const primary: InvitationCodeDTO = createMockInvitationCode({
      id: 'inv-primary',
      code: 'PRIM-01',
      guestName: 'Alice Primary',
      email: 'shared@example.com',
      members: [
        makeMember({
          id: 'pm-0',
          invitationCodeId: 'inv-primary',
          fullName: 'Alice Primary',
          role: 'PRIMARY',
          email: 'shared@example.com',
          displayOrder: 0,
        }),
        makeMember({
          id: 'pm-1',
          invitationCodeId: 'inv-primary',
          fullName: 'Bob Partner',
          role: 'PARTNER',
          email: 'bob@example.com',
          displayOrder: 1,
        }),
        makeMember({
          id: 'pm-2',
          invitationCodeId: 'inv-primary',
          fullName: 'Open Plus-One Slot',
          role: 'PLUS_ONE',
          email: 'placeholder@example.com',
          displayOrder: 2,
        }),
      ],
    });

    const sec1: InvitationCodeDTO = createMockInvitationCode({
      id: 'inv-sec-1',
      code: 'SEC-01',
      guestName: 'Bob Partner',
      members: [
        // Tie-break case 1: email matches pm-0 (index 0), name matches pm-1 (index 1) -> must pick pm-0!
        makeMember({
          id: 'sm-tie-email-first',
          invitationCodeId: 'inv-sec-1',
          fullName: '  BOB PARTNER  ',
          role: 'PRIMARY',
          email: 'SHARED@EXAMPLE.COM ',
          displayOrder: 0,
        }),
        // Tie-break case 2: name matches pm-0 (index 0), email matches pm-1 (index 1) -> must pick pm-0!
        makeMember({
          id: 'sm-tie-name-first',
          invitationCodeId: 'inv-sec-1',
          fullName: 'alice primary',
          role: 'PARTNER',
          email: 'BOB@example.com',
          displayOrder: 1,
        }),
        // Placeholder plus-one with no email -> must NOT match pm-2 by placeholder name; kept as new candidate
        makeMember({
          id: 'sm-placeholder-no-email',
          invitationCodeId: 'inv-sec-1',
          fullName: 'Plus One #1',
          role: 'PLUS_ONE',
          email: null,
          displayOrder: 2,
        }),
        // Placeholder plus-one with matching email -> matches pm-2 by email
        makeMember({
          id: 'sm-placeholder-email-match',
          invitationCodeId: 'inv-sec-1',
          fullName: 'Guest 2',
          role: 'PLUS_ONE',
          email: 'PLACEHOLDER@example.com',
          displayOrder: 3,
        }),
        // Distinct named member kept so sec2 can pair onto it (3-way pairing)
        makeMember({
          id: 'sm-carol-kept',
          invitationCodeId: 'inv-sec-1',
          fullName: 'Carol Kept',
          role: 'PARTNER',
          email: 'carol@example.com',
          displayOrder: 4,
        }),
      ],
    });

    const sec2: InvitationCodeDTO = createMockInvitationCode({
      id: 'inv-sec-2',
      code: 'SEC-02',
      guestName: 'Carol Duplicate',
      members: [
        // Pairs onto earlier kept secondary sm-carol-kept by trimmed case-insensitive name
        makeMember({
          id: 'sm-carol-dup',
          invitationCodeId: 'inv-sec-2',
          fullName: ' carol kept ',
          role: 'PRIMARY',
          email: null,
          displayOrder: 0,
        }),
        // Another placeholder -> must NOT match pm-2 or sm-placeholder-no-email
        makeMember({
          id: 'sm-guest-placeholder',
          invitationCodeId: 'inv-sec-2',
          fullName: 'Open Plus-One Slot',
          role: 'PLUS_ONE',
          email: '   ',
          displayOrder: 1,
        }),
      ],
    });

    const ws = assertParity({
      selectedGuests: [primary, sec1, sec2],
      resolvedPrimaryMergeId: 'inv-primary',
      mergeDryRunPreview: null,
      customMemberResolutions: {},
      targetTableIdOverride: undefined,
      addressSourceIdOverride: undefined,
      contactSourceIdOverride: undefined,
    })!;

    expect(ws.resolutionByMemberId.get('sm-tie-email-first')).toEqual({
      sourceMemberId: 'sm-tie-email-first',
      action: 'pair',
      targetMemberId: 'pm-0',
    });
    expect(ws.resolutionByMemberId.get('sm-tie-name-first')).toEqual({
      sourceMemberId: 'sm-tie-name-first',
      action: 'pair',
      targetMemberId: 'pm-0',
    });
    expect(ws.resolutionByMemberId.get('sm-placeholder-no-email')).toEqual({
      sourceMemberId: 'sm-placeholder-no-email',
      action: 'keep',
      role: 'PLUS_ONE',
    });
    expect(ws.resolutionByMemberId.get('sm-placeholder-email-match')).toEqual({
      sourceMemberId: 'sm-placeholder-email-match',
      action: 'pair',
      targetMemberId: 'pm-2',
    });
    expect(ws.resolutionByMemberId.get('sm-carol-dup')).toEqual({
      sourceMemberId: 'sm-carol-dup',
      action: 'pair',
      targetMemberId: 'sm-carol-kept',
    });
    expect(ws.resolutionByMemberId.get('sm-guest-placeholder')).toEqual({
      sourceMemberId: 'sm-guest-placeholder',
      action: 'keep',
      role: 'PLUS_ONE',
    });
  });

  it('matches linear reference with server dry-run preview, dropped primary, WCAG 4.1.2 fallback, and RSVP conflicts', () => {
    const primary = createMockInvitationCode({
      id: 'inv-p',
      code: 'P-1',
      guestName: 'Dana Host',
      tableId: 'tbl-1',
    });
    const sec = createMockInvitationCode({
      id: 'inv-s',
      code: 'S-1',
      guestName: 'Alex Guest',
      tableId: 'tbl-2',
    });

    const preview: MergeInvitationCodesPreviewResult = {
      success: true,
      dryRun: true,
      primaryId: 'inv-p',
      secondaryIds: ['inv-s'],
      resolvedTableId: 'tbl-1',
      resolvedTableName: 'Table 1',
      resolvedTableCapacity: 8,
      availableTables: [
        { id: 'tbl-1', name: 'Table 1', capacity: 8 },
        { id: 'tbl-2', name: 'Table 2', capacity: 8 },
      ],
      members: [
        {
          id: 'pm-host',
          invitationCodeId: 'inv-p',
          invitationCode: 'P-1',
          isFromPrimary: true,
          fullName: 'Dana Host',
          firstName: 'Dana',
          lastName: 'Host',
          role: 'PRIMARY',
          suggestedAction: 'keep',
          suggestedTargetMemberId: null,
          suggestedRole: 'PRIMARY',
          email: 'dana@example.com',
          phone: null,
          dietaryNotes: null,
          sourceTableId: 'tbl-1',
          sourceTableName: 'Table 1',
          sourceSeatNumber: 1,
          resolvedSeatNumber: 1,
          seatRemapped: false,
          crossTableCleared: false,
          rsvps: [],
        },
        {
          id: 'pm-slot',
          invitationCodeId: 'inv-p',
          invitationCode: 'P-1',
          isFromPrimary: true,
          fullName: 'Open Plus-One Slot',
          firstName: '',
          lastName: '',
          role: 'PLUS_ONE',
          suggestedAction: 'keep',
          suggestedTargetMemberId: null,
          suggestedRole: 'PLUS_ONE',
          email: null,
          phone: null,
          dietaryNotes: null,
          sourceTableId: 'tbl-1',
          sourceTableName: 'Table 1',
          sourceSeatNumber: 2,
          resolvedSeatNumber: 2,
          seatRemapped: false,
          crossTableCleared: false,
          rsvps: [],
        },
        {
          id: 'pm-dropped',
          invitationCodeId: 'inv-p',
          invitationCode: 'P-1',
          isFromPrimary: true,
          fullName: 'Dropped Slot',
          firstName: 'Dropped',
          lastName: 'Slot',
          role: 'PLUS_ONE',
          suggestedAction: 'drop',
          suggestedTargetMemberId: null,
          suggestedRole: 'PLUS_ONE',
          email: null,
          phone: null,
          dietaryNotes: null,
          sourceTableId: 'tbl-1',
          sourceTableName: 'Table 1',
          sourceSeatNumber: null,
          resolvedSeatNumber: null,
          seatRemapped: false,
          crossTableCleared: false,
          rsvps: [],
        },
        {
          id: 'sm-alex',
          invitationCodeId: 'inv-s',
          invitationCode: 'S-1',
          isFromPrimary: false,
          fullName: 'Alex Guest',
          firstName: 'Alex',
          lastName: 'Guest',
          role: 'PRIMARY',
          suggestedAction: 'pair',
          suggestedTargetMemberId: 'pm-slot',
          suggestedRole: 'PARTNER',
          email: 'alex@example.com',
          phone: null,
          dietaryNotes: null,
          sourceTableId: 'tbl-2',
          sourceTableName: 'Table 2',
          sourceSeatNumber: 1,
          resolvedSeatNumber: null,
          seatRemapped: false,
          crossTableCleared: true,
          rsvps: [],
        },
        {
          id: 'sm-invalid-target',
          invitationCodeId: 'inv-s',
          invitationCode: 'S-1',
          isFromPrimary: false,
          fullName: 'Morgan Fallback',
          firstName: 'Morgan',
          lastName: 'Fallback',
          role: 'CHILD',
          suggestedAction: 'pair',
          suggestedTargetMemberId: 'pm-dropped',
          suggestedRole: 'CHILD',
          email: null,
          phone: null,
          dietaryNotes: null,
          sourceTableId: 'tbl-2',
          sourceTableName: 'Table 2',
          sourceSeatNumber: null,
          resolvedSeatNumber: null,
          seatRemapped: false,
          crossTableCleared: false,
          rsvps: [],
        },
      ],
      rsvpConflicts: [
        {
          subEventId: 'se-ceremony',
          subEventTitle: 'Ceremony',
          primaryMemberId: 'pm-slot',
          primaryMemberName: 'Open Plus-One Slot',
          secondaryMemberId: 'sm-alex',
          secondaryMemberName: 'Alex Guest',
          primaryStatus: 'pending',
          secondaryStatus: 'attending',
          primaryMealLabel: null,
          secondaryMealLabel: 'Fish',
          defaultWinnerMemberId: 'sm-alex',
        },
        {
          subEventId: 'se-dinner',
          subEventTitle: 'Dinner',
          primaryMemberId: 'pm-slot',
          primaryMemberName: 'Open Plus-One Slot',
          secondaryMemberId: 'sm-alex',
          secondaryMemberName: 'Alex Guest',
          primaryStatus: 'attending',
          secondaryStatus: 'declined',
          primaryMealLabel: 'Veg',
          secondaryMealLabel: null,
          defaultWinnerMemberId: 'pm-slot',
        },
      ],
    };

    const ws = assertParity({
      selectedGuests: [primary, sec],
      resolvedPrimaryMergeId: 'inv-p',
      mergeDryRunPreview: preview,
      customMemberResolutions: {
        'sm-alex': {
          sourceMemberId: 'sm-alex',
          action: 'pair',
          targetMemberId: 'pm-slot',
          rsvpWinners: { '*': 'sm-alex' },
        },
      },
      targetTableIdOverride: undefined,
      addressSourceIdOverride: undefined,
      contactSourceIdOverride: undefined,
    })!;

    // Wildcard '*' stripped and per-event defaults initialized
    expect(ws.resolutionByMemberId.get('sm-alex')).toEqual({
      sourceMemberId: 'sm-alex',
      action: 'pair',
      targetMemberId: 'pm-slot',
      rsvpWinners: {
        'se-ceremony': 'sm-alex',
        'se-dinner': 'pm-slot',
      },
    });

    // Dropped primary member cannot be paired onto -> WCAG 4.1.2 fallback to keep
    expect(ws.resolutionByMemberId.get('sm-invalid-target')).toEqual({
      sourceMemberId: 'sm-invalid-target',
      action: 'keep',
      role: 'CHILD',
    });

    // Pre-indexed RSVP conflicts lookup matches
    expect(ws.rsvpConflictsByMemberPair.get('sm-alex')?.get('pm-slot')).toHaveLength(2);

    // Placeholder promotion reflected in resultingMembers
    expect(ws.resultingMembers.find((m) => m.id === 'pm-slot')).toEqual({
      id: 'pm-slot',
      fullName: 'Alex Guest',
      role: 'PARTNER',
      note: 'Promoted from paired guest (Alex Guest) • Chair #2',
    });
  });
});
