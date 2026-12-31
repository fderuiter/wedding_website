import { BaseService } from '@/core/infrastructure/service';
import { BaseRepository } from '@/core/infrastructure/repository';
import {
  InvitationCodeDTO,
  InvitationCodeInputSchema,
  InvitationCodeUpdateInputSchema,
  HouseholdMemberDTO,
  HouseholdMemberRole,
  DryRunValidatedRow,
  DryRunValidationSummary,
  DryRunValidationResponse,
  MergeDuplicatesOptions,
  MergeInvitationCodesPreviewResult,
  MergeInvitationCodesResult,
  MergeMemberResolutionInput,
  MergePreviewConflictItem,
  MergePreviewMemberItem,
  MergePreviewMemberRsvpEntry,
} from './schemas';
import { executeInTransaction } from '@/lib/transaction';
import { createAuditSnapshot } from '@/lib/audit';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import { stripAddressCollectionTag } from '@/utils/addressCollectionTag';
import { parseExtraFields } from '@/utils/extraFields';
import { computeGuestSearchNameKeys } from '@/utils/guestSignInRecovery';
import { Prisma } from '@prisma/client';
import {
  OPEN_PLUS_ONE_PLACEHOLDER,
  deriveHouseholdMembersFromInvitation,
  generateRandomCode,
  isPlaceholderPlusOneName,
} from './utils/invitation';
import {
  normalizeMealOptions,
  normalizeMealSelections,
  normalizeCustomAnswers,
  normalizePlusOneNames,
  pruneRsvpDraftForMembers,
} from '@/utils/rsvpPrompts';
import {
  BatchInvitationCodeRecord,
  InvitationCollisionStrategy,
  NormalizedHouseholdMemberInput,
  NormalizedInvitationCodeRecord,
  computeMergedInvitationPreview,
  mergeDietaryNotes,
  normalizeBatchInvitationRecord,
  normalizeHouseholdMemberInputs,
  normalizeInvitationCode,
  normalizePartialInvitationFields,
  normalizePartyTags,
  resolveBatchGuestMatches,
  splitMemberFullName,
  validateInvitationGuestFields,
  validateInvitationGuestFieldsWithColumns,
} from '@/utils/invitationValidation';

function buildSynthesizedMemberInputsFromRecord(record: {
  guestName?: string | null;
  email?: string | null;
  dietaryNotes?: string | null;
  partyTags?: string[] | null;
  plusOneAllocations?: number | null;
  plusOneFirstName?: string | null;
  plusOneLastName?: string | null;
  seatNumber?: number | null;
  plusOneSeatNumbers?: number[] | null;
  extraFields?: unknown;
}): NormalizedHouseholdMemberInput[] {
  const derived = deriveHouseholdMembersFromInvitation(record);
  return derived.map((m, idx) => ({
    fullName: m.fullName,
    firstName: m.firstName ?? null,
    lastName: m.lastName ?? null,
    role: m.role,
    email: m.email ?? null,
    phone: m.phone ?? null,
    dietaryNotes: m.dietaryNotes ?? null,
    tags: m.tags,
    displayOrder: idx,
    seatNumber: m.seatNumber ?? null,
  }));
}

const BULK_SQL_VALUES_CHUNK_SIZE = 250;

const BATCH_MATCH_CANDIDATE_SELECT = {
  id: true,
  code: true,
  guestName: true,
  email: true,
  householdName: true,
  partyTags: true,
} as const;

type BatchMatchCandidateRecord = {
  id: string;
  code: string;
  guestName: string;
  email: string | null;
  householdName: string | null;
  partyTags: string[];
};

type BatchCandidateLookupClient = Pick<Prisma.TransactionClient, 'invitationCode'>;

function extractBatchLookupCandidates(
  normalizedRows: ReadonlyArray<NormalizedInvitationCodeRecord>
): {
  codes: string[];
  emails: string[];
  guestNames: string[];
} {
  const seenCodes = new Set<string>();
  const seenEmails = new Set<string>();
  const seenGuestNames = new Set<string>();
  const codes: string[] = [];
  const emails: string[] = [];
  const guestNames: string[] = [];

  for (const row of normalizedRows) {
    const code = row.code ? row.code.trim().toUpperCase() : '';
    if (code) {
      if (!seenCodes.has(code)) {
        seenCodes.add(code);
        codes.push(code);
      }
      continue;
    }

    if (row.email) {
      const trimmedEmail = row.email.trim();
      const emailKey = trimmedEmail.toLowerCase();
      if (emailKey && !seenEmails.has(emailKey)) {
        seenEmails.add(emailKey);
        emails.push(emailKey);
      }
    }

    if (row.guestName) {
      const collapsedName = row.guestName.trim().replace(/\s+/g, ' ');
      const nameKey = collapsedName.toLowerCase();
      if (nameKey && !seenGuestNames.has(nameKey)) {
        seenGuestNames.add(nameKey);
        guestNames.push(collapsedName);
      }
    }
  }

  return { codes, emails, guestNames };
}

function chunkArray<T>(items: ReadonlyArray<T>, chunkSize: number = BULK_SQL_VALUES_CHUNK_SIZE): T[][] {
  if (items.length === 0) return [];
  const size = Math.max(1, chunkSize);
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

interface HouseholdMemberTxClient {
  $executeRaw?: (query: Prisma.Sql) => Promise<number>;
  householdMember?: {
    findMany?: (args: {
      where: { invitationCodeId: string | { in: string[] } };
      orderBy: { displayOrder: 'asc' };
    }) => Promise<HouseholdMemberDTO[]>;
    update?: (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => Promise<HouseholdMemberDTO>;
    create?: (args: {
      data: Record<string, unknown>;
    }) => Promise<{ id?: string }>;
    createMany?: (args: {
      data: Array<Record<string, unknown>>;
    }) => Promise<unknown>;
    deleteMany?: (args: {
      where: { id: { in: string[] } };
    }) => Promise<unknown>;
  };
}

interface BatchHouseholdMemberUpdateRow {
  id: string;
  fullName: string;
  firstName: string | null;
  lastName: string | null;
  role: HouseholdMemberRole;
  email: string | null;
  phone: string | null;
  dietaryNotes: string | null;
  tags: string[];
  displayOrder: number;
  hasSeatNumber: boolean;
  seatNumber: number | null;
}

async function reconcileHouseholdMembersBatchInTx(
  client: unknown,
  desiredByInvitationId: Map<string, NormalizedHouseholdMemberInput[]>,
  preloadedExistingByInvitationId?: Map<string, HouseholdMemberDTO[]>
): Promise<Map<string, HouseholdMemberDTO[]>> {
  const result = new Map<string, HouseholdMemberDTO[]>();
  const typedClient = client as HouseholdMemberTxClient | null | undefined;
  if (
    desiredByInvitationId.size === 0 ||
    typeof typedClient?.householdMember?.findMany !== 'function'
  ) {
    return result;
  }

  const targetIds = Array.from(desiredByInvitationId.keys());
  let existingByInvitationId: Map<string, HouseholdMemberDTO[]>;

  if (preloadedExistingByInvitationId) {
    existingByInvitationId = preloadedExistingByInvitationId;
  } else {
    const allExisting = await typedClient.householdMember.findMany({
      where: { invitationCodeId: { in: targetIds } },
      orderBy: { displayOrder: 'asc' },
    });
    existingByInvitationId = new Map<string, HouseholdMemberDTO[]>();
    for (const member of allExisting) {
      if (!member.invitationCodeId) continue;
      const list = existingByInvitationId.get(member.invitationCodeId);
      if (list) list.push(member);
      else existingByInvitationId.set(member.invitationCodeId, [member]);
    }
  }

  const updates: BatchHouseholdMemberUpdateRow[] = [];
  const creates: Array<Record<string, unknown>> = [];
  const idsToDelete: string[] = [];
  const mergedInMemoryByInviteId = new Map<string, HouseholdMemberDTO[]>();

  const canUpdate =
    typeof typedClient.$executeRaw === 'function' ||
    typeof typedClient.householdMember.update === 'function';
  const canCreate =
    typeof typedClient.householdMember.createMany === 'function' ||
    typeof typedClient.householdMember.create === 'function';

  for (const [invitationCodeId, desiredMembers] of desiredByInvitationId.entries()) {
    const existing = existingByInvitationId.get(invitationCodeId) ?? [];
    const existingById = new Map(existing.map((m) => [m.id, m]));
    const usedIds = new Set<string>();
    const nextMembersForInvite: HouseholdMemberDTO[] = [];

    for (let idx = 0; idx < desiredMembers.length; idx++) {
      const m = desiredMembers[idx];
      let targetId: string | undefined;
      if (m.id && existingById.has(m.id) && !usedIds.has(m.id)) {
        targetId = m.id;
      } else if (idx === 0) {
        const existingPrimary = existing.find((em) => em.role === 'PRIMARY' && !usedIds.has(em.id));
        if (existingPrimary) {
          targetId = existingPrimary.id;
        }
      }

      if (targetId && canUpdate) {
        usedIds.add(targetId);
        const normalizedTags = Array.isArray(m.tags) ? m.tags : [];
        updates.push({
          id: targetId,
          fullName: m.fullName,
          firstName: m.firstName ?? null,
          lastName: m.lastName ?? null,
          role: m.role,
          email: m.email ?? null,
          phone: m.phone ?? null,
          dietaryNotes: m.dietaryNotes ?? null,
          tags: normalizedTags,
          displayOrder: idx,
          hasSeatNumber: m.seatNumber !== undefined,
          seatNumber: m.seatNumber ?? null,
        });
        const prev = existingById.get(targetId)!;
        nextMembersForInvite.push({
          ...prev,
          fullName: m.fullName,
          firstName: m.firstName ?? null,
          lastName: m.lastName ?? null,
          role: m.role,
          email: m.email ?? null,
          phone: m.phone ?? null,
          dietaryNotes: m.dietaryNotes ?? null,
          tags: [...normalizedTags],
          displayOrder: idx,
          ...(m.seatNumber !== undefined ? { seatNumber: m.seatNumber } : {}),
        });
      } else if (canCreate) {
        creates.push({
          invitationCodeId,
          fullName: m.fullName,
          firstName: m.firstName ?? null,
          lastName: m.lastName ?? null,
          role: m.role,
          email: m.email ?? null,
          phone: m.phone ?? null,
          dietaryNotes: m.dietaryNotes ?? null,
          tags: Array.isArray(m.tags) ? m.tags : [],
          displayOrder: idx,
          seatNumber: m.seatNumber ?? null,
        });
      }
    }

    for (const em of existing) {
      if (!usedIds.has(em.id)) {
        idsToDelete.push(em.id);
      }
    }

    nextMembersForInvite.sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
    mergedInMemoryByInviteId.set(invitationCodeId, nextMembersForInvite);
  }

  if (updates.length > 0) {
    if (typeof typedClient.$executeRaw === 'function') {
      const householdMemberTable = Prisma.raw(qualifyPostgresTable('HouseholdMember'));
      for (const chunk of chunkArray(updates)) {
        const valueRows = chunk.map(
          (u) => Prisma.sql`(
            ${u.id}::text,
            ${u.fullName}::text,
            ${u.firstName}::text,
            ${u.lastName}::text,
            ${u.role}::text,
            ${u.email}::text,
            ${u.phone}::text,
            ${u.dietaryNotes}::text,
            ${u.tags}::text[],
            ${u.displayOrder}::integer,
            ${u.seatNumber}::integer,
            ${u.hasSeatNumber}::boolean
          )`
        );
        const values = Prisma.join(valueRows, ', ');
        await typedClient.$executeRaw(Prisma.sql`
          UPDATE ${householdMemberTable} AS t
          SET
            "fullName" = v."fullName",
            "firstName" = v."firstName",
            "lastName" = v."lastName",
            "role" = v."role",
            "email" = v."email",
            "phone" = v."phone",
            "dietaryNotes" = v."dietaryNotes",
            "tags" = v."tags",
            "displayOrder" = v."displayOrder",
            "seatNumber" = CASE WHEN v."has_seatNumber" THEN v."seatNumber" ELSE t."seatNumber" END,
            "updatedAt" = NOW()
          FROM (VALUES ${values}) AS v(
            "id",
            "fullName",
            "firstName",
            "lastName",
            "role",
            "email",
            "phone",
            "dietaryNotes",
            "tags",
            "displayOrder",
            "seatNumber",
            "has_seatNumber"
          )
          WHERE t."id" = v."id"
        `);
      }
    } else if (typeof typedClient.householdMember.update === 'function') {
      for (const u of updates) {
        await typedClient.householdMember.update({
          where: { id: u.id },
          data: {
            fullName: u.fullName,
            firstName: u.firstName,
            lastName: u.lastName,
            role: u.role,
            email: u.email,
            phone: u.phone,
            dietaryNotes: u.dietaryNotes,
            tags: u.tags,
            displayOrder: u.displayOrder,
            ...(u.hasSeatNumber ? { seatNumber: u.seatNumber } : {}),
          },
        });
      }
    }
  }

  if (creates.length > 0) {
    if (typeof typedClient.householdMember.createMany === 'function') {
      await typedClient.householdMember.createMany({ data: creates });
    } else if (typeof typedClient.householdMember.create === 'function') {
      for (const createData of creates) {
        await typedClient.householdMember.create({ data: createData });
      }
    }
  }

  if (idsToDelete.length > 0 && typeof typedClient.householdMember.deleteMany === 'function') {
    await typedClient.householdMember.deleteMany({
      where: { id: { in: idsToDelete } },
    });
  }

  if (creates.length > 0) {
    const refreshed = await typedClient.householdMember.findMany({
      where: { invitationCodeId: { in: targetIds } },
      orderBy: { displayOrder: 'asc' },
    });
    for (const id of targetIds) {
      result.set(id, []);
    }
    for (const member of refreshed) {
      if (!member.invitationCodeId) continue;
      const list = result.get(member.invitationCodeId);
      if (list) list.push(member);
      else result.set(member.invitationCodeId, [member]);
    }
    return result;
  }

  return mergedInMemoryByInviteId;
}

async function reconcileHouseholdMembersInTx(
  client: unknown,
  invitationCodeId: string,
  desiredMembers: NormalizedHouseholdMemberInput[]
): Promise<HouseholdMemberDTO[]> {
  const typedClient = client as HouseholdMemberTxClient | null | undefined;
  if (typeof typedClient?.householdMember?.findMany !== 'function') {
    return [];
  }

  const existing: HouseholdMemberDTO[] = await typedClient.householdMember.findMany({
    where: { invitationCodeId },
    orderBy: { displayOrder: 'asc' },
  });
  const existingById = new Map(existing.map((m) => [m.id, m]));
  const usedIds = new Set<string>();

  for (let idx = 0; idx < desiredMembers.length; idx++) {
    const m = desiredMembers[idx];
    let targetId: string | undefined;
    if (m.id && existingById.has(m.id) && !usedIds.has(m.id)) {
      targetId = m.id;
    } else if (idx === 0) {
      const existingPrimary = existing.find((em) => em.role === 'PRIMARY' && !usedIds.has(em.id));
      if (existingPrimary) {
        targetId = existingPrimary.id;
      }
    }

    if (targetId && typeof typedClient.householdMember.update === 'function') {
      usedIds.add(targetId);
      await typedClient.householdMember.update({
        where: { id: targetId },
        data: {
          fullName: m.fullName,
          firstName: m.firstName,
          lastName: m.lastName,
          role: m.role,
          email: m.email,
          phone: m.phone,
          dietaryNotes: m.dietaryNotes,
          tags: m.tags,
          displayOrder: idx,
          ...(m.seatNumber !== undefined ? { seatNumber: m.seatNumber } : {}),
        },
      });
    } else if (typeof typedClient.householdMember.create === 'function') {
      const created = await typedClient.householdMember.create({
        data: {
          invitationCodeId,
          fullName: m.fullName,
          firstName: m.firstName,
          lastName: m.lastName,
          role: m.role,
          email: m.email,
          phone: m.phone,
          dietaryNotes: m.dietaryNotes,
          tags: m.tags,
          displayOrder: idx,
          seatNumber: m.seatNumber ?? null,
        },
      });
      if (created?.id) {
        usedIds.add(created.id);
      }
    }
  }

  const idsToDelete = existing.filter((m) => !usedIds.has(m.id)).map((m) => m.id);
  if (idsToDelete.length > 0 && typeof typedClient.householdMember.deleteMany === 'function') {
    await typedClient.householdMember.deleteMany({
      where: { id: { in: idsToDelete } },
    });
  }

  return typedClient.householdMember.findMany({
    where: { invitationCodeId },
    orderBy: { displayOrder: 'asc' },
  });
}

interface HouseholdScalarProjectionTxClient extends HouseholdMemberTxClient {
  invitationCode?: {
    findUnique?: (args: { where: { id: string } }) => Promise<InvitationCodeDTO | null>;
    update?: (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => Promise<InvitationCodeDTO>;
  };
}

interface ProjectedHouseholdScalars {
  guestName: string;
  email: string | null;
  dietaryNotes: string | null;
  plusOneAllocations: number;
  plusOneFirstName: string | null;
  plusOneLastName: string | null;
  seatNumber: number | null;
  plusOneSeatNumbers: number[];
  namedCompanionNames: string[];
  primaryPhone: string | null;
}

function computeScalarProjectionFromMembers(
  members: ReadonlyArray<HouseholdMemberDTO>
): ProjectedHouseholdScalars | null {
  if (!Array.isArray(members) || members.length === 0) {
    return null;
  }
  const ordered = [...members].sort((a, b) => {
    const aPrimary = a.role === 'PRIMARY' ? 0 : 1;
    const bPrimary = b.role === 'PRIMARY' ? 0 : 1;
    if (aPrimary !== bPrimary) return aPrimary - bPrimary;
    return (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
  });
  const primary = ordered[0];
  const companions = ordered.slice(1);
  const namedCompanions = companions.filter((c) => !isPlaceholderPlusOneName(c.fullName));
  const firstNamed = namedCompanions[0] ?? null;
  const firstSplit = firstNamed ? splitMemberFullName(firstNamed.fullName) : null;

  return {
    guestName: primary.fullName,
    email: primary.email ?? null,
    dietaryNotes: mergeDietaryNotes(ordered.map((m) => m.dietaryNotes)),
    plusOneAllocations: companions.length,
    plusOneFirstName: firstNamed ? (firstNamed.firstName ?? firstSplit?.firstName ?? null) : null,
    plusOneLastName: firstNamed ? (firstNamed.lastName ?? firstSplit?.lastName ?? null) : null,
    seatNumber:
      typeof primary.seatNumber === 'number' && primary.seatNumber > 0 ? primary.seatNumber : null,
    plusOneSeatNumbers: companions
      .map((c) => c.seatNumber)
      .filter((s): s is number => typeof s === 'number' && s > 0),
    namedCompanionNames: namedCompanions.map((c) => c.fullName),
    primaryPhone: primary.phone ?? null,
  };
}

export async function projectHouseholdScalarsInTx(
  client: unknown,
  invitationCodeId: string,
  options?: { syncExtraPlusOneNames?: boolean }
): Promise<{ record: InvitationCodeDTO | null; members: HouseholdMemberDTO[] } | null> {
  const typedClient = client as HouseholdScalarProjectionTxClient | null | undefined;
  if (typeof typedClient?.householdMember?.findMany !== 'function') {
    return null;
  }

  const members = await typedClient.householdMember.findMany({
    where: { invitationCodeId },
    orderBy: { displayOrder: 'asc' },
  });
  const projected = computeScalarProjectionFromMembers(members);
  if (!projected) {
    return null;
  }

  if (typeof typedClient.invitationCode?.update !== 'function') {
    return { record: null, members };
  }

  const existingInvite =
    typeof typedClient.invitationCode?.findUnique === 'function'
      ? await typedClient.invitationCode.findUnique({
        where: { id: invitationCodeId },
      })
      : null;
  const hasTable = existingInvite ? Boolean(existingInvite.tableId) : true;

  const updateData: Record<string, unknown> = {
    guestName: projected.guestName,
    email: projected.email,
    dietaryNotes: projected.dietaryNotes,
    plusOneAllocations: projected.plusOneAllocations,
    plusOneFirstName: projected.plusOneFirstName,
    plusOneLastName: projected.plusOneLastName,
    searchNameKeys: computeGuestSearchNameKeys({
      guestName: projected.guestName,
      plusOneFirstName: projected.plusOneFirstName,
      plusOneLastName: projected.plusOneLastName,
      members,
    }),
    seatNumber: hasTable ? projected.seatNumber : null,
    plusOneSeatNumbers: hasTable ? projected.plusOneSeatNumbers : [],
  };

  if (options?.syncExtraPlusOneNames !== false && existingInvite) {
    const nextExtra = parseExtraFields(existingInvite.extraFields, { clone: true });
    const hadPlusOneNames = Array.isArray(nextExtra.plusOneNames);
    if (hadPlusOneNames || projected.namedCompanionNames.length > 0) {
      nextExtra.plusOneNames = projected.namedCompanionNames;
    }
    if (projected.primaryPhone) {
      nextExtra.phone = projected.primaryPhone;
    }
    if (Object.keys(nextExtra).length > 0) {
      updateData.extraFields = nextExtra as Prisma.InputJsonValue;
    }
  }

  const updated = await typedClient.invitationCode.update({
    where: { id: invitationCodeId },
    data: updateData,
  });
  updated.members = members;
  return { record: updated, members };
}

interface BatchScalarProjectionUpdateRow {
  id: string;
  guestName: string;
  email: string | null;
  dietaryNotes: string | null;
  plusOneAllocations: number;
  plusOneFirstName: string | null;
  plusOneLastName: string | null;
  searchNameKeys: string[];
  seatNumber: number | null;
  plusOneSeatNumbers: number[];
  hasExtraFields: boolean;
  extraFields: Prisma.InputJsonValue | null;
}

async function projectHouseholdScalarsBatchInTx(
  client: unknown,
  invitationsById: Map<string, InvitationCodeDTO>,
  membersByInvitationId: Map<string, HouseholdMemberDTO[]>,
  options?: { syncExtraPlusOneNames?: boolean }
): Promise<Map<string, { scalars: Record<string, unknown>; members: HouseholdMemberDTO[] }>> {
  const result = new Map<
    string,
    { scalars: Record<string, unknown>; members: HouseholdMemberDTO[] }
  >();
  const typedClient = client as HouseholdScalarProjectionTxClient | null | undefined;
  if (
    membersByInvitationId.size === 0 ||
    typeof typedClient?.householdMember?.findMany !== 'function'
  ) {
    return result;
  }

  const updates: BatchScalarProjectionUpdateRow[] = [];

  for (const [invitationCodeId, members] of membersByInvitationId.entries()) {
    const projected = computeScalarProjectionFromMembers(members);
    if (!projected) continue;

    const existingInvite = invitationsById.get(invitationCodeId) ?? null;
    const hasTable = existingInvite ? Boolean(existingInvite.tableId) : true;
    const seatNumber = hasTable ? projected.seatNumber : null;
    const plusOneSeatNumbers = hasTable ? projected.plusOneSeatNumbers : [];

    let hasExtraFields = false;
    let extraFields: Prisma.InputJsonValue | null = null;
    if (options?.syncExtraPlusOneNames !== false && existingInvite) {
      const nextExtra = parseExtraFields(existingInvite.extraFields, { clone: true });
      const hadPlusOneNames = Array.isArray(nextExtra.plusOneNames);
      if (hadPlusOneNames || projected.namedCompanionNames.length > 0) {
        nextExtra.plusOneNames = projected.namedCompanionNames;
      }
      if (projected.primaryPhone) {
        nextExtra.phone = projected.primaryPhone;
      }
      if (Object.keys(nextExtra).length > 0) {
        hasExtraFields = true;
        extraFields = nextExtra as Prisma.InputJsonValue;
      }
    }

    const searchNameKeys = computeGuestSearchNameKeys({
      guestName: projected.guestName,
      plusOneFirstName: projected.plusOneFirstName,
      plusOneLastName: projected.plusOneLastName,
      members,
    });

    const scalars: Record<string, unknown> = {
      guestName: projected.guestName,
      email: projected.email,
      dietaryNotes: projected.dietaryNotes,
      plusOneAllocations: projected.plusOneAllocations,
      plusOneFirstName: projected.plusOneFirstName,
      plusOneLastName: projected.plusOneLastName,
      searchNameKeys,
      seatNumber,
      plusOneSeatNumbers,
      ...(hasExtraFields ? { extraFields } : {}),
    };

    result.set(invitationCodeId, { scalars, members });
    updates.push({
      id: invitationCodeId,
      guestName: projected.guestName,
      email: projected.email,
      dietaryNotes: projected.dietaryNotes,
      plusOneAllocations: projected.plusOneAllocations,
      plusOneFirstName: projected.plusOneFirstName,
      plusOneLastName: projected.plusOneLastName,
      searchNameKeys,
      seatNumber,
      plusOneSeatNumbers,
      hasExtraFields,
      extraFields,
    });
  }

  if (updates.length === 0) {
    return result;
  }

  if (typeof typedClient.$executeRaw === 'function') {
    const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));
    for (const chunk of chunkArray(updates)) {
      const valueRows = chunk.map(
        (u) => Prisma.sql`(
          ${u.id}::text,
          ${u.guestName}::text,
          ${u.email}::text,
          ${u.dietaryNotes}::text,
          ${u.plusOneAllocations}::integer,
          ${u.plusOneFirstName}::text,
          ${u.plusOneLastName}::text,
          ${u.searchNameKeys}::text[],
          ${u.seatNumber}::integer,
          ${u.plusOneSeatNumbers}::integer[],
          ${u.hasExtraFields && u.extraFields !== null ? JSON.stringify(u.extraFields) : null}::jsonb,
          ${u.hasExtraFields}::boolean
        )`
      );
      const values = Prisma.join(valueRows, ', ');
      await typedClient.$executeRaw(Prisma.sql`
        UPDATE ${invitationCodeTable} AS t
        SET
          "guestName" = v."guestName",
          "email" = v."email",
          "dietaryNotes" = v."dietaryNotes",
          "plusOneAllocations" = v."plusOneAllocations",
          "plusOneFirstName" = v."plusOneFirstName",
          "plusOneLastName" = v."plusOneLastName",
          "searchNameKeys" = v."searchNameKeys",
          "seatNumber" = v."seatNumber",
          "plusOneSeatNumbers" = v."plusOneSeatNumbers",
          "extraFields" = CASE WHEN v."has_extraFields" THEN v."extraFields" ELSE t."extraFields" END,
          "updatedAt" = NOW()
        FROM (VALUES ${values}) AS v(
          "id",
          "guestName",
          "email",
          "dietaryNotes",
          "plusOneAllocations",
          "plusOneFirstName",
          "plusOneLastName",
          "searchNameKeys",
          "seatNumber",
          "plusOneSeatNumbers",
          "extraFields",
          "has_extraFields"
        )
        WHERE t."id" = v."id"
      `);
    }
  } else if (typeof typedClient.invitationCode?.update === 'function') {
    for (const u of updates) {
      const entry = result.get(u.id);
      if (!entry) continue;
      await typedClient.invitationCode.update({
        where: { id: u.id },
        data: entry.scalars,
      });
    }
  }

  return result;
}

interface MergeHouseholdMemberPatch {
  invitationCodeId?: string;
  fullName?: string;
  firstName?: string | null;
  lastName?: string | null;
  role?: HouseholdMemberRole;
  email?: string | null;
  phone?: string | null;
  dietaryNotes?: string | null;
  tags?: string[];
  displayOrder?: number;
  seatNumber?: number | null;
}

async function flushMergeHouseholdMemberUpdatesInTx(
  client: {
    $executeRaw?: (query: Prisma.Sql) => Promise<number>;
    householdMember?: {
      update?: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown>;
    };
  },
  patchesById: Map<string, MergeHouseholdMemberPatch>
): Promise<void> {
  if (patchesById.size === 0) return;
  const entries = Array.from(patchesById.entries());

  if (typeof client.$executeRaw === 'function') {
    const table = Prisma.raw(qualifyPostgresTable('HouseholdMember'));
    for (const chunk of chunkArray(entries)) {
      const rows = chunk.map(
        ([id, p]) => Prisma.sql`(
          ${id}::text,
          ${'invitationCodeId' in p ? p.invitationCodeId : null}::text,
          ${'invitationCodeId' in p}::boolean,
          ${'fullName' in p ? p.fullName : null}::text,
          ${'fullName' in p}::boolean,
          ${'firstName' in p ? (p.firstName ?? null) : null}::text,
          ${'firstName' in p}::boolean,
          ${'lastName' in p ? (p.lastName ?? null) : null}::text,
          ${'lastName' in p}::boolean,
          ${'role' in p ? p.role : null}::text,
          ${'role' in p}::boolean,
          ${'email' in p ? (p.email ?? null) : null}::text,
          ${'email' in p}::boolean,
          ${'phone' in p ? (p.phone ?? null) : null}::text,
          ${'phone' in p}::boolean,
          ${'dietaryNotes' in p ? (p.dietaryNotes ?? null) : null}::text,
          ${'dietaryNotes' in p}::boolean,
          ${'tags' in p ? (p.tags ?? []) : null}::text[],
          ${'tags' in p}::boolean,
          ${'displayOrder' in p ? p.displayOrder : null}::integer,
          ${'displayOrder' in p}::boolean,
          ${'seatNumber' in p ? (p.seatNumber ?? null) : null}::integer,
          ${'seatNumber' in p}::boolean
        )`
      );
      const values = Prisma.join(rows, ', ');
      await client.$executeRaw(Prisma.sql`
        UPDATE ${table} AS t
        SET
          "invitationCodeId" = CASE WHEN v."has_invitationCodeId" THEN v."invitationCodeId" ELSE t."invitationCodeId" END,
          "fullName" = CASE WHEN v."has_fullName" THEN v."fullName" ELSE t."fullName" END,
          "firstName" = CASE WHEN v."has_firstName" THEN v."firstName" ELSE t."firstName" END,
          "lastName" = CASE WHEN v."has_lastName" THEN v."lastName" ELSE t."lastName" END,
          "role" = CASE WHEN v."has_role" THEN v."role" ELSE t."role" END,
          "email" = CASE WHEN v."has_email" THEN v."email" ELSE t."email" END,
          "phone" = CASE WHEN v."has_phone" THEN v."phone" ELSE t."phone" END,
          "dietaryNotes" = CASE WHEN v."has_dietaryNotes" THEN v."dietaryNotes" ELSE t."dietaryNotes" END,
          "tags" = CASE WHEN v."has_tags" THEN v."tags" ELSE t."tags" END,
          "displayOrder" = CASE WHEN v."has_displayOrder" THEN v."displayOrder" ELSE t."displayOrder" END,
          "seatNumber" = CASE WHEN v."has_seatNumber" THEN v."seatNumber" ELSE t."seatNumber" END,
          "updatedAt" = NOW()
        FROM (VALUES ${values}) AS v(
          "id",
          "invitationCodeId",
          "has_invitationCodeId",
          "fullName",
          "has_fullName",
          "firstName",
          "has_firstName",
          "lastName",
          "has_lastName",
          "role",
          "has_role",
          "email",
          "has_email",
          "phone",
          "has_phone",
          "dietaryNotes",
          "has_dietaryNotes",
          "tags",
          "has_tags",
          "displayOrder",
          "has_displayOrder",
          "seatNumber",
          "has_seatNumber"
        )
        WHERE t."id" = v."id"
      `);
    }
  } else if (typeof client.householdMember?.update === 'function') {
    for (const [id, patch] of entries) {
      await client.householdMember.update({
        where: { id },
        data: { ...patch },
      });
    }
  }
}

interface MergeSubEventMemberRsvpUpdateRow {
  id: string;
  subEventRsvpId?: string;
  householdMemberId?: string;
  status: 'attending' | 'declined' | 'pending';
  mealOptionId: string | null;
  dietaryNotes: string | null;
}

async function flushSubEventMemberRsvpUpdatesInTx(
  client: {
    $executeRaw?: (query: Prisma.Sql) => Promise<number>;
    subEventMemberRsvp?: {
      update?: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown>;
    };
  },
  updates: ReadonlyArray<MergeSubEventMemberRsvpUpdateRow>
): Promise<void> {
  if (updates.length === 0) return;
  if (typeof client.$executeRaw === 'function') {
    const table = Prisma.raw(qualifyPostgresTable('SubEventMemberRsvp'));
    for (const chunk of chunkArray(updates)) {
      const rows = chunk.map(
        (u) => Prisma.sql`(
          ${u.id}::text,
          ${u.subEventRsvpId ?? null}::text,
          ${u.subEventRsvpId !== undefined}::boolean,
          ${u.householdMemberId ?? null}::text,
          ${u.householdMemberId !== undefined}::boolean,
          ${u.status}::text,
          ${u.mealOptionId}::text,
          ${u.dietaryNotes}::text
        )`
      );
      const values = Prisma.join(rows, ', ');
      await client.$executeRaw(Prisma.sql`
        UPDATE ${table} AS t
        SET
          "subEventRsvpId" = CASE WHEN v."has_subEventRsvpId" THEN v."subEventRsvpId" ELSE t."subEventRsvpId" END,
          "householdMemberId" = CASE WHEN v."has_householdMemberId" THEN v."householdMemberId" ELSE t."householdMemberId" END,
          "status" = v."status",
          "mealOptionId" = v."mealOptionId",
          "dietaryNotes" = v."dietaryNotes",
          "updatedAt" = NOW()
        FROM (VALUES ${values}) AS v(
          "id",
          "subEventRsvpId",
          "has_subEventRsvpId",
          "householdMemberId",
          "has_householdMemberId",
          "status",
          "mealOptionId",
          "dietaryNotes"
        )
        WHERE t."id" = v."id"
      `);
    }
  } else if (typeof client.subEventMemberRsvp?.update === 'function') {
    for (const u of updates) {
      await client.subEventMemberRsvp.update({
        where: { id: u.id },
        data: {
          ...(u.subEventRsvpId !== undefined ? { subEventRsvpId: u.subEventRsvpId } : {}),
          ...(u.householdMemberId !== undefined ? { householdMemberId: u.householdMemberId } : {}),
          status: u.status,
          mealOptionId: u.mealOptionId,
          dietaryNotes: u.dietaryNotes,
        },
      });
    }
  }
}

interface MergeSubEventRsvpUpdateRow {
  id: string;
  invitationCodeId?: string;
  status?: string;
  plusOneCount?: number;
  dietaryNotes?: string;
  mealSelections?: string[];
  customAnswers?: Record<string, string>;
  plusOneNames?: string[];
}

async function flushSubEventRsvpUpdatesInTx(
  client: {
    $executeRaw?: (query: Prisma.Sql) => Promise<number>;
    subEventRsvp?: {
      update?: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown>;
    };
  },
  updates: ReadonlyArray<MergeSubEventRsvpUpdateRow>
): Promise<void> {
  if (updates.length === 0) return;

  if (
    (updates.length === 1 || typeof client.$executeRaw !== 'function') &&
    typeof client.subEventRsvp?.update === 'function'
  ) {
    for (const u of updates) {
      const data: Record<string, unknown> = {};
      if (u.invitationCodeId !== undefined) data.invitationCodeId = u.invitationCodeId;
      if (u.status !== undefined) data.status = u.status;
      if (u.plusOneCount !== undefined) data.plusOneCount = u.plusOneCount;
      if (u.dietaryNotes !== undefined) data.dietaryNotes = u.dietaryNotes;
      if (u.mealSelections !== undefined) data.mealSelections = u.mealSelections;
      if (u.customAnswers !== undefined) data.customAnswers = u.customAnswers;
      if (u.plusOneNames !== undefined) data.plusOneNames = u.plusOneNames;
      await client.subEventRsvp.update({
        where: { id: u.id },
        data,
      });
    }
    return;
  }

  if (typeof client.$executeRaw === 'function') {
    const table = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
    for (const chunk of chunkArray(updates)) {
      const rows = chunk.map(
        (u) => Prisma.sql`(
          ${u.id}::text,
          ${u.invitationCodeId ?? null}::text,
          ${u.invitationCodeId !== undefined}::boolean,
          ${u.status ?? null}::text,
          ${u.status !== undefined}::boolean,
          ${u.plusOneCount ?? null}::integer,
          ${u.plusOneCount !== undefined}::boolean,
          ${u.dietaryNotes ?? null}::text,
          ${u.dietaryNotes !== undefined}::boolean,
          ${u.mealSelections !== undefined ? JSON.stringify(u.mealSelections) : null}::jsonb,
          ${u.mealSelections !== undefined}::boolean,
          ${u.customAnswers !== undefined ? JSON.stringify(u.customAnswers) : null}::jsonb,
          ${u.customAnswers !== undefined}::boolean,
          ${u.plusOneNames !== undefined ? JSON.stringify(u.plusOneNames) : null}::jsonb,
          ${u.plusOneNames !== undefined}::boolean
        )`
      );
      const values = Prisma.join(rows, ', ');
      await client.$executeRaw(Prisma.sql`
        UPDATE ${table} AS t
        SET
          "invitationCodeId" = CASE WHEN v."has_invitationCodeId" THEN v."invitationCodeId" ELSE t."invitationCodeId" END,
          "status" = CASE WHEN v."has_status" THEN v."status" ELSE t."status" END,
          "plusOneCount" = CASE WHEN v."has_plusOneCount" THEN v."plusOneCount" ELSE t."plusOneCount" END,
          "dietaryNotes" = CASE WHEN v."has_dietaryNotes" THEN v."dietaryNotes" ELSE t."dietaryNotes" END,
          "mealSelections" = CASE WHEN v."has_mealSelections" THEN v."mealSelections" ELSE t."mealSelections" END,
          "customAnswers" = CASE WHEN v."has_customAnswers" THEN v."customAnswers" ELSE t."customAnswers" END,
          "plusOneNames" = CASE WHEN v."has_plusOneNames" THEN v."plusOneNames" ELSE t."plusOneNames" END,
          "updatedAt" = NOW()
        FROM (VALUES ${values}) AS v(
          "id",
          "invitationCodeId",
          "has_invitationCodeId",
          "status",
          "has_status",
          "plusOneCount",
          "has_plusOneCount",
          "dietaryNotes",
          "has_dietaryNotes",
          "mealSelections",
          "has_mealSelections",
          "customAnswers",
          "has_customAnswers",
          "plusOneNames",
          "has_plusOneNames"
        )
        WHERE t."id" = v."id"
      `);
    }
  }
}

async function flushBroadcastMessageTargetFiltersInTx(
  client: {
    $executeRaw?: (query: Prisma.Sql) => Promise<number>;
    broadcastMessage?: {
      update?: (args: { where: { id: string }; data: { targetFilters: Prisma.InputJsonValue } }) => Promise<unknown>;
    };
  },
  updates: ReadonlyArray<{ id: string; targetFilters: Record<string, unknown> }>
): Promise<void> {
  if (updates.length === 0) return;

  if (
    (updates.length === 1 || typeof client.$executeRaw !== 'function') &&
    typeof client.broadcastMessage?.update === 'function'
  ) {
    for (const u of updates) {
      await client.broadcastMessage.update({
        where: { id: u.id },
        data: {
          targetFilters: u.targetFilters as Prisma.InputJsonValue,
        },
      });
    }
    return;
  }

  if (typeof client.$executeRaw === 'function') {
    const table = Prisma.raw(qualifyPostgresTable('BroadcastMessage'));
    for (const chunk of chunkArray(updates)) {
      const rows = chunk.map(
        (u) => Prisma.sql`(
          ${u.id}::text,
          ${JSON.stringify(u.targetFilters)}::jsonb
        )`
      );
      const values = Prisma.join(rows, ', ');
      await client.$executeRaw(Prisma.sql`
        UPDATE ${table} AS t
        SET
          "targetFilters" = v."targetFilters",
          "updatedAt" = NOW()
        FROM (VALUES ${values}) AS v(
          "id",
          "targetFilters"
        )
        WHERE t."id" = v."id"
      `);
    }
  }
}

function buildDesiredMembersFromExistingAndScalarPatch(
  existingMembers: ReadonlyArray<HouseholdMemberDTO>,
  record: {
    id?: string | null;
    guestName?: string | null;
    email?: string | null;
    dietaryNotes?: string | null;
    partyTags?: string[] | null;
    plusOneAllocations?: number | null;
    plusOneFirstName?: string | null;
    plusOneLastName?: string | null;
    tableId?: string | null;
    seatNumber?: number | null;
    plusOneSeatNumbers?: number[] | null;
    extraFields?: unknown;
  },
  changedFields: {
    hasGuestName?: boolean;
    hasEmail?: boolean;
    hasDietaryNotes?: boolean;
    hasPlusOneAllocations?: boolean;
    hasPlusOneNames?: boolean;
    hasTableCleared?: boolean;
    hasSeatNumber?: boolean;
  }
): NormalizedHouseholdMemberInput[] {
  if (existingMembers.length === 0) {
    return buildSynthesizedMemberInputsFromRecord(record);
  }

  const ordered = [...existingMembers].sort((a, b) => {
    const aPrimary = a.role === 'PRIMARY' ? 0 : 1;
    const bPrimary = b.role === 'PRIMARY' ? 0 : 1;
    if (aPrimary !== bPrimary) return aPrimary - bPrimary;
    return (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
  });

  const primary = ordered[0];
  const companions = ordered.slice(1);

  const nextPrimaryName =
    changedFields.hasGuestName && typeof record.guestName === 'string' && record.guestName.trim()
      ? record.guestName.trim()
      : primary.fullName;
  const primarySplit = splitMemberFullName(nextPrimaryName);

  const desired: NormalizedHouseholdMemberInput[] = [
    {
      id: primary.id,
      fullName: nextPrimaryName,
      firstName: primarySplit.firstName,
      lastName: primarySplit.lastName,
      role: 'PRIMARY',
      email: changedFields.hasEmail ? (record.email ?? null) : (primary.email ?? null),
      phone: primary.phone ?? null,
      dietaryNotes:
        changedFields.hasDietaryNotes && ordered.length === 1
          ? (record.dietaryNotes ?? null)
          : (primary.dietaryNotes ?? null),
      tags: Array.isArray(primary.tags) ? [...primary.tags] : [],
      displayOrder: 0,
      seatNumber: changedFields.hasTableCleared
        ? null
        : changedFields.hasSeatNumber
          ? (record.seatNumber ?? null)
          : (primary.seatNumber ?? null),
    },
  ];

  const targetCompanionCount = changedFields.hasPlusOneAllocations
    ? Math.max(0, record.plusOneAllocations ?? 0)
    : companions.length;

  let keptCompanions = [...companions];
  if (keptCompanions.length > targetCompanionCount) {
    const excess = keptCompanions.length - targetCompanionCount;
    let removed = 0;
    // Drop open placeholder PLUS_ONE slots from the tail first before trimming named slots
    for (let i = keptCompanions.length - 1; i >= 0 && removed < excess; i--) {
      if (isPlaceholderPlusOneName(keptCompanions[i].fullName)) {
        keptCompanions.splice(i, 1);
        removed++;
      }
    }
    if (keptCompanions.length > targetCompanionCount) {
      keptCompanions = keptCompanions.slice(0, targetCompanionCount);
    }
  }

  const nextScalarComp0 = [record.plusOneFirstName, record.plusOneLastName]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim())
    .join(' ');

  keptCompanions.forEach((comp, idx) => {
    let fullName = comp.fullName;
    let firstName = comp.firstName ?? null;
    let lastName = comp.lastName ?? null;
    const role: HouseholdMemberRole =
      comp.role === 'PARTNER' || comp.role === 'CHILD' || comp.role === 'PLUS_ONE'
        ? comp.role
        : 'PARTNER';

    if (idx === 0 && changedFields.hasPlusOneNames) {
      if (nextScalarComp0 && !isPlaceholderPlusOneName(nextScalarComp0)) {
        fullName = nextScalarComp0;
        const split = splitMemberFullName(nextScalarComp0);
        firstName = record.plusOneFirstName ?? split.firstName;
        lastName = record.plusOneLastName ?? split.lastName;
      }
    }

    desired.push({
      id: comp.id,
      fullName,
      firstName: isPlaceholderPlusOneName(fullName) ? null : firstName,
      lastName: isPlaceholderPlusOneName(fullName) ? null : lastName,
      role,
      email: comp.email ?? null,
      phone: comp.phone ?? null,
      dietaryNotes: comp.dietaryNotes ?? null,
      tags: Array.isArray(comp.tags) ? [...comp.tags] : [],
      displayOrder: idx + 1,
      seatNumber: changedFields.hasTableCleared ? null : (comp.seatNumber ?? null),
    });
  });

  while (desired.length < 1 + targetCompanionCount) {
    const cIdx = desired.length - 1;
    const useScalarName =
      cIdx === 0 && nextScalarComp0 && !isPlaceholderPlusOneName(nextScalarComp0);
    const fullName = useScalarName ? nextScalarComp0 : OPEN_PLUS_ONE_PLACEHOLDER;
    const split = useScalarName ? splitMemberFullName(nextScalarComp0) : { firstName: null, lastName: null };
    desired.push({
      fullName,
      firstName: split.firstName,
      lastName: split.lastName,
      role: useScalarName ? 'PARTNER' : 'PLUS_ONE',
      email: null,
      phone: null,
      dietaryNotes: null,
      tags: [],
      displayOrder: desired.length,
      seatNumber: null,
    });
  }

  return desired;
}

function areLikelySameHouseholdPerson(
  a: { fullName: string; role?: string },
  b: { fullName: string; role?: string }
): boolean {
  if (isPlaceholderPlusOneName(a.fullName) || isPlaceholderPlusOneName(b.fullName)) {
    return false;
  }
  const cleanA = a.fullName.trim().replace(/\s+/g, ' ').toLowerCase();
  const cleanB = b.fullName.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!cleanA || !cleanB) return false;
  if (cleanA === cleanB) return true;

  const tokensA = cleanA
    .split(' ')
    .map((t) => t.replace(/\.+$/, ''))
    .filter(Boolean);
  const tokensB = cleanB
    .split(' ')
    .map((t) => t.replace(/\.+$/, ''))
    .filter(Boolean);
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  if (tokensA[0] !== tokensB[0]) return false;

  if (
    (tokensA.length === 1 || tokensB.length === 1) &&
    a.role === 'PRIMARY' &&
    b.role === 'PRIMARY'
  ) {
    return true;
  }

  if (tokensA.length >= 2 && tokensB.length >= 2) {
    const lastA = tokensA[tokensA.length - 1];
    const lastB = tokensB[tokensB.length - 1];
    if (lastA === lastB) return true;
    if (lastA.length === 1 && lastB.startsWith(lastA)) return true;
    if (lastB.length === 1 && lastA.startsWith(lastB)) return true;
  }

  return false;
}

interface ReconcileSubEventRsvpTxClient {
  $executeRaw?: (query: Prisma.Sql) => Promise<number>;
  $queryRaw?: (query: Prisma.Sql) => Promise<unknown>;
  householdMember?: {
    findMany?: (args: {
      where: { invitationCodeId: string | { in: string[] } };
      orderBy?: { displayOrder: 'asc' };
    }) => Promise<HouseholdMemberDTO[]>;
  };
  subEventRsvp?: {
    findMany?: (args: {
      where: { invitationCodeId: string | { in: string[] } };
      orderBy?: { createdAt: 'asc' } | Array<Record<string, 'asc' | 'desc'>>;
    }) => Promise<
      Array<{
        id: string;
        invitationCodeId: string;
        subEventId: string;
        status: string;
        plusOneCount: number;
        mealSelections?: unknown;
        plusOneNames?: unknown;
        memberRsvps?: Array<{
          id?: string;
          subEventRsvpId?: string;
          householdMemberId: string;
          status: string;
          mealOptionId?: string | null;
        }>;
      }>
    >;
    update?: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown>;
  };
  subEventMemberRsvp?: {
    findMany?: (args: {
      where: { subEventRsvpId: { in: string[] } };
    }) => Promise<
      Array<{
        id: string;
        subEventRsvpId: string;
        householdMemberId: string;
        status: string;
        mealOptionId: string | null;
      }>
    >;
  };
}

export interface LegacyCompanionSyncHint {
  oldCompanion0: string;
  nextCompanion0: string;
}

export interface ReconcileSubEventRsvpsOptions {
  legacyCompanionSyncByInviteId?: Map<string, LegacyCompanionSyncHint>;
  syncLegacyPrimaryProjection?: boolean;
  syncLegacyCompanionProjection?: boolean;
}

function arraysEqualStrings(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Recomputes parent SubEventRsvp fields (`status`, `plusOneCount`, `plusOneNames`, `mealSelections`)
 * from surviving SubEventMemberRsvp + HouseholdMember rows inside an active transaction.
 *
 * Returns the deduplicated list of invitationCodeIds that currently have at least one SubEventRsvp
 * row so callers can safely invoke `SubEventService.resyncInvitationCodesByIds` without clearing
 * non-RSVP invitation codes.
 */
export async function reconcileSubEventRsvpsFromMembersInTx(
  client: unknown,
  invitationCodeIds: ReadonlyArray<string>,
  options?: ReconcileSubEventRsvpsOptions
): Promise<{ affectedInvitationCodeIds: string[]; updatedRsvpCount: number }> {
  const uniqueIds = Array.from(new Set(invitationCodeIds.filter(Boolean)));
  const typedClient = client as ReconcileSubEventRsvpTxClient | null | undefined;
  if (
    uniqueIds.length === 0 ||
    typeof typedClient?.subEventRsvp?.findMany !== 'function'
  ) {
    return { affectedInvitationCodeIds: [], updatedRsvpCount: 0 };
  }

  const rsvps = await typedClient.subEventRsvp.findMany({
    where: {
      invitationCodeId: uniqueIds.length === 1 ? uniqueIds[0] : { in: uniqueIds },
    },
    orderBy: { createdAt: 'asc' },
  });

  if (!Array.isArray(rsvps) || rsvps.length === 0) {
    return { affectedInvitationCodeIds: [], updatedRsvpCount: 0 };
  }

  const affectedInviteIdSet = new Set<string>();
  const rsvpIds: string[] = [];
  for (const rsvp of rsvps) {
    const invId = rsvp.invitationCodeId ?? (uniqueIds.length === 1 ? uniqueIds[0] : '');
    if (invId) {
      affectedInviteIdSet.add(invId);
    }
    if (rsvp.id) {
      rsvpIds.push(rsvp.id);
    }
  }
  const affectedInvitationCodeIds = Array.from(affectedInviteIdSet);

  const memberRsvpsByRsvpId = new Map<
    string,
    Array<{
      householdMemberId: string;
      status: string;
      mealOptionId?: string | null;
    }>
  >();

  if (
    rsvpIds.length > 0 &&
    typeof typedClient.subEventMemberRsvp?.findMany === 'function'
  ) {
    const memberRsvps = await typedClient.subEventMemberRsvp.findMany({
      where: { subEventRsvpId: { in: rsvpIds } },
    });
    for (const mr of Array.isArray(memberRsvps) ? memberRsvps : []) {
      const list = memberRsvpsByRsvpId.get(mr.subEventRsvpId) ?? [];
      list.push(mr);
      memberRsvpsByRsvpId.set(mr.subEventRsvpId, list);
    }
  } else {
    for (const rsvp of rsvps) {
      if (Array.isArray(rsvp.memberRsvps) && rsvp.memberRsvps.length > 0) {
        memberRsvpsByRsvpId.set(rsvp.id, rsvp.memberRsvps);
      }
    }
  }

  const membersByInviteId = new Map<string, Map<string, HouseholdMemberDTO>>();
  if (
    affectedInvitationCodeIds.length > 0 &&
    typeof typedClient.householdMember?.findMany === 'function'
  ) {
    const members = await typedClient.householdMember.findMany({
      where: {
        invitationCodeId:
          affectedInvitationCodeIds.length === 1
            ? affectedInvitationCodeIds[0]
            : { in: affectedInvitationCodeIds },
      },
      orderBy: { displayOrder: 'asc' },
    });
    for (const member of Array.isArray(members) ? members : []) {
      const invId =
        member.invitationCodeId ??
        (affectedInvitationCodeIds.length === 1 ? affectedInvitationCodeIds[0] : '');
      if (!invId || !member.id) continue;
      let map = membersByInviteId.get(invId);
      if (!map) {
        map = new Map<string, HouseholdMemberDTO>();
        membersByInviteId.set(invId, map);
      }
      map.set(member.id, member);
    }
  }

  const updates: MergeSubEventRsvpUpdateRow[] = [];
  const resyncInvitationCodeIdSet = new Set<string>();

  for (const rsvp of rsvps) {
    const invId = rsvp.invitationCodeId ?? (uniqueIds.length === 1 ? uniqueIds[0] : '');
    const rawMemberRsvps = memberRsvpsByRsvpId.get(rsvp.id) ?? [];

    if (rawMemberRsvps.length > 0) {
      if (invId) {
        resyncInvitationCodeIdSet.add(invId);
      }
      const memberMap = membersByInviteId.get(invId);
      const survivingEntries = rawMemberRsvps
        .map((mr) => ({
          mr,
          member: memberMap?.get(mr.householdMemberId) ?? null,
        }))
        .filter((entry) => !memberMap || entry.member !== null)
        .sort((a, b) => {
          const aPrimary = a.member?.role === 'PRIMARY' ? 0 : 1;
          const bPrimary = b.member?.role === 'PRIMARY' ? 0 : 1;
          if (aPrimary !== bPrimary) return aPrimary - bPrimary;
          const aOrder = a.member?.displayOrder ?? 0;
          const bOrder = b.member?.displayOrder ?? 0;
          if (aOrder !== bOrder) return aOrder - bOrder;
          return a.mr.householdMemberId.localeCompare(b.mr.householdMemberId);
        });

      const attendingEntries = survivingEntries.filter((e) => e.mr.status === 'attending');
      const hasPendingEntry = survivingEntries.some((e) => e.mr.status === 'pending');
      const hasDeclinedEntry = survivingEntries.some((e) => e.mr.status === 'declined');

      const nextStatus: 'attending' | 'declined' | 'pending' =
        attendingEntries.length > 0
          ? 'attending'
          : hasPendingEntry
            ? 'pending'
            : hasDeclinedEntry
              ? 'declined'
              : 'pending';
      const nextPlusOneCount =
        attendingEntries.length > 0 ? Math.max(0, attendingEntries.length - 1) : 0;
      const nextPlusOneNames = attendingEntries
        .filter(
          (e) =>
            e.member &&
            e.member.role !== 'PRIMARY' &&
            !isPlaceholderPlusOneName(e.member.fullName)
        )
        .map((e) => e.member!.fullName);
      const nextMealSelections = attendingEntries
        .map((e) => (typeof e.mr.mealOptionId === 'string' ? e.mr.mealOptionId.trim() : ''))
        .filter(Boolean);

      const prevPlusOneNames = normalizePlusOneNames(rsvp.plusOneNames);
      const prevMealSelections = normalizeMealSelections(rsvp.mealSelections);

      if (
        nextStatus !== rsvp.status ||
        nextPlusOneCount !== (rsvp.plusOneCount ?? 0) ||
        !arraysEqualStrings(nextPlusOneNames, prevPlusOneNames) ||
        !arraysEqualStrings(nextMealSelections, prevMealSelections)
      ) {
        updates.push({
          id: rsvp.id,
          status: nextStatus,
          plusOneCount: nextPlusOneCount,
          plusOneNames: nextPlusOneNames,
          mealSelections: nextMealSelections,
        });
      }
    } else {
      let legacyRsvpChanged = false;
      if (options?.legacyCompanionSyncByInviteId?.has(invId)) {
        const hint = options.legacyCompanionSyncByInviteId.get(invId)!;
        if (rsvp.status === 'attending' && (rsvp.plusOneCount ?? 0) > 0) {
          const rNames = normalizePlusOneNames(rsvp.plusOneNames);
          while (rNames.length < rsvp.plusOneCount) {
            rNames.push('');
          }
          if (hint.nextCompanion0) {
            if (!rNames[0] || rNames[0] === hint.oldCompanion0) {
              if (rNames[0] !== hint.nextCompanion0) {
                rNames[0] = hint.nextCompanion0;
                legacyRsvpChanged = true;
              }
            }
          } else if (rNames[0] && (!hint.oldCompanion0 || rNames[0] === hint.oldCompanion0)) {
            rNames[0] = '';
            legacyRsvpChanged = true;
          }
          if (legacyRsvpChanged) {
            updates.push({
              id: rsvp.id,
              plusOneNames: rNames,
            });
          }
        }
      }

      const hasLegacyMeals = normalizeMealSelections(rsvp.mealSelections).length > 0;
      const shouldResyncLegacyForPrimary =
        Boolean(options?.syncLegacyPrimaryProjection) && hasLegacyMeals;
      const shouldResyncLegacyForCompanion =
        Boolean(options?.syncLegacyCompanionProjection) ||
        (legacyRsvpChanged && hasLegacyMeals);

      if (invId && (shouldResyncLegacyForPrimary || shouldResyncLegacyForCompanion)) {
        resyncInvitationCodeIdSet.add(invId);
      }
    }
  }

  if (updates.length > 0) {
    await flushSubEventRsvpUpdatesInTx(typedClient, updates);
  }

  return {
    affectedInvitationCodeIds: Array.from(resyncInvitationCodeIdSet),
    updatedRsvpCount: updates.length,
  };
}

async function reconcileAndResyncInvitationRsvpsInTx(
  tx: unknown,
  invitationCodeIds: ReadonlyArray<string>,
  author: string,
  options?: ReconcileSubEventRsvpsOptions
): Promise<Map<string, Partial<InvitationCodeDTO>>> {
  const resyncedById = new Map<string, Partial<InvitationCodeDTO>>();
  const { affectedInvitationCodeIds } = await reconcileSubEventRsvpsFromMembersInTx(
    tx,
    invitationCodeIds,
    options
  );
  if (affectedInvitationCodeIds.length === 0) {
    return resyncedById;
  }

  const { SubEventService } = await import('@/features/sub-events');
  const subEventService = new SubEventService(tx);
  const resyncedRecords = await subEventService.resyncInvitationCodesByIds(
    affectedInvitationCodeIds,
    author,
    { preserveInviteDietaryNotes: true }
  );
  for (const rec of Array.isArray(resyncedRecords) ? resyncedRecords : []) {
    if (rec && typeof rec === 'object' && typeof (rec as { id?: unknown }).id === 'string') {
      resyncedById.set((rec as { id: string }).id, rec as Partial<InvitationCodeDTO>);
    }
  }
  return resyncedById;
}

const RESERVED_BATCH_UPDATE_RSVP_KEYS = new Set([
  'attendanceStatus',
  'rsvpStatus',
  'attendance',
  'rsvp',
  'attending',
  'status',
  'plusOneCount',
  'attendingPlusOneCount',
  'dietaryTags',
  'mealSelections',
  'mealSummary',
  'customAnswers',
  'customAnswersSummary',
  'eventRsvps',
]);

function sanitizeBatchUpdateExtraFields(
  extraFields: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  if (!extraFields || typeof extraFields !== 'object' || Array.isArray(extraFields)) {
    return undefined;
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extraFields)) {
    if (RESERVED_BATCH_UPDATE_RSVP_KEYS.has(key)) {
      continue;
    }
    if (key === 'plusOneNames') {
      if (Array.isArray(value)) {
        const cleanedNames = value
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean);
        if (cleanedNames.length > 0) {
          sanitized.plusOneNames = cleanedNames;
        }
      }
      continue;
    }
    if (value !== undefined) {
      sanitized[key] = value;
    }
  }

  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

export class InvitationCodeAdminService extends BaseService<InvitationCodeDTO> {
  static ENTITY_KEY = 'invitation-codes';

  protected override reorderColumn = null;

  constructor() {
    super(new BaseRepository<InvitationCodeDTO>('invitationCode'), 'InvitationCode', {
      createSchema: InvitationCodeInputSchema,
      updateSchema: InvitationCodeUpdateInputSchema,
    });
  }

  async findMany(
    args?: Record<string, unknown> & {
      select?: Record<string, unknown>;
      include?: Record<string, unknown>;
    }
  ): Promise<InvitationCodeDTO[]> {
    if (
      typeof this.repo.client?.householdMember?.findMany === 'function' &&
      !args?.select &&
      args?.include?.members === undefined
    ) {
      return super.findMany({
        ...args,
        include: {
          ...(args?.include || {}),
          members: { orderBy: { displayOrder: 'asc' } },
        },
      });
    }
    return super.findMany(args);
  }

  async findById(id: string): Promise<InvitationCodeDTO | null> {
    if (
      typeof this.repo.client?.householdMember?.findMany === 'function' &&
      typeof this.repo.client?.invitationCode?.findUnique === 'function'
    ) {
      return this.repo.client.invitationCode.findUnique({
        where: { id },
        include: { members: { orderBy: { displayOrder: 'asc' } } },
      });
    }
    return super.findById(id);
  }

  async create(
    data: Partial<InvitationCodeDTO> & Record<string, unknown>,
    author: string = 'Admin'
  ): Promise<InvitationCodeDTO> {
    return this.repo.transaction(async (txRepo) => {
      const validated = await this.validate(data, txRepo.client, 'create');
      const { members: rawMembers, ...dataWithoutMembers } = validated;
      const normalizedMembers = normalizeHouseholdMemberInputs(
        rawMembers as Parameters<typeof normalizeHouseholdMemberInputs>[0]
      );

      if (normalizedMembers && normalizedMembers.length > 0) {
        const primary =
          normalizedMembers.find((m) => m.role === 'PRIMARY') ?? normalizedMembers[0];
        primary.role = 'PRIMARY';
        if (!dataWithoutMembers.guestName) {
          dataWithoutMembers.guestName = primary.fullName;
        }
        if (dataWithoutMembers.email === undefined && primary.email) {
          dataWithoutMembers.email = primary.email;
        }
        if (dataWithoutMembers.dietaryNotes === undefined) {
          dataWithoutMembers.dietaryNotes = mergeDietaryNotes(
            normalizedMembers.map((m) => m.dietaryNotes)
          );
        }
        const companions = normalizedMembers.filter((m) => m !== primary);
        dataWithoutMembers.plusOneAllocations = companions.length;
        const firstNamedCompanion = companions.find((c) => !isPlaceholderPlusOneName(c.fullName));
        if (firstNamedCompanion) {
          if (dataWithoutMembers.plusOneFirstName === undefined) {
            dataWithoutMembers.plusOneFirstName = firstNamedCompanion.firstName;
          }
          if (dataWithoutMembers.plusOneLastName === undefined) {
            dataWithoutMembers.plusOneLastName = firstNamedCompanion.lastName;
          }
        } else {
          dataWithoutMembers.plusOneFirstName = null;
          dataWithoutMembers.plusOneLastName = null;
        }
      }

      const processedData = await this.preSave(dataWithoutMembers, txRepo.client, author);
      processedData.searchNameKeys = computeGuestSearchNameKeys({
        guestName:
          typeof processedData.guestName === 'string' ? processedData.guestName : '',
        plusOneFirstName:
          typeof processedData.plusOneFirstName === 'string'
            ? processedData.plusOneFirstName
            : null,
        plusOneLastName:
          typeof processedData.plusOneLastName === 'string'
            ? processedData.plusOneLastName
            : null,
        members: normalizedMembers && normalizedMembers.length > 0 ? normalizedMembers : null,
      });
      const record = await txRepo.create(processedData);

      if (typeof txRepo.client?.householdMember?.createMany === 'function' && record?.id) {
        const desired =
          normalizedMembers && normalizedMembers.length > 0
            ? normalizedMembers
            : buildSynthesizedMemberInputsFromRecord(record);
        await txRepo.client.householdMember.createMany({
          data: desired.map((m, idx) => ({
            invitationCodeId: record.id,
            fullName: m.fullName,
            firstName: m.firstName,
            lastName: m.lastName,
            role: idx === 0 && !desired.some((d) => d.role === 'PRIMARY') ? 'PRIMARY' : m.role,
            email: m.email,
            phone: m.phone,
            dietaryNotes: m.dietaryNotes,
            tags: m.tags,
            displayOrder: idx,
            seatNumber: m.seatNumber ?? null,
          })),
        });
        const projected = await projectHouseholdScalarsInTx(txRepo.client, record.id);
        if (projected?.record) {
          Object.assign(record, projected.record);
        } else if (projected?.members) {
          record.members = projected.members;
        }
      }

      await this.createSnapshot(record.id, record, author, txRepo.client);
      return record;
    });
  }

  protected override async validate(
    data: unknown,
    client?: Prisma.TransactionClient,
    mode: 'create' | 'update' = 'create'
  ): Promise<Record<string, unknown>> {
    const errors = validateInvitationGuestFields(data, {
      mode: 'service',
      partial: mode === 'update',
    });
    if (errors.length > 0) {
      throw new Error(errors[0]);
    }
    return (await super.validate(data, client, mode)) as Record<string, unknown>;
  }

  protected async preSave(
    data: Record<string, unknown>,
    client?: Prisma.TransactionClient,
    _author?: string
  ): Promise<Record<string, unknown>> {
    const finalData = normalizePartialInvitationFields(data);
    const activeClient = client || this.repo.client;

    const normalizedCode = normalizeInvitationCode(finalData.code);
    if (!normalizedCode) {
      let uniqueCode = '';
      let attempts = 0;
      while (attempts < 10) {
        const potentialCode = generateRandomCode();
        const existing = await activeClient.invitationCode.findUnique({
          where: { code: potentialCode },
        });
        if (!existing) {
          uniqueCode = potentialCode;
          break;
        }
        attempts++;
      }
      if (!uniqueCode) {
        throw new Error('Failed to generate a unique invitation code.');
      }
      finalData.code = uniqueCode;
    } else {
      finalData.code = normalizedCode;
      const existing = await activeClient.invitationCode.findUnique({
        where: { code: finalData.code },
      });
      if (existing) {
        // Handled by Prisma unique constraint or update collision check
      }
    }

    return finalData;
  }

  async update(
    id: string,
    data: Partial<InvitationCodeDTO> & Record<string, unknown>,
    author: string = 'Admin'
  ): Promise<InvitationCodeDTO> {
    return this.repo.transaction(async (txRepo) => {
      const validated = await this.validate(data, txRepo.client, 'update');

      const { members: rawMembers, ...dataWithoutMembers } = validated;
      const normalizedMembers = normalizeHouseholdMemberInputs(
        rawMembers as Parameters<typeof normalizeHouseholdMemberInputs>[0]
      );

      if (normalizedMembers && normalizedMembers.length > 0) {
        const primaryIndex = normalizedMembers.findIndex((m) => m.role === 'PRIMARY');
        if (primaryIndex === -1) {
          normalizedMembers[0].role = 'PRIMARY';
        } else if (primaryIndex > 0) {
          const [primaryItem] = normalizedMembers.splice(primaryIndex, 1);
          normalizedMembers.unshift(primaryItem);
        }
        const primary = normalizedMembers[0];
        if (dataWithoutMembers.guestName === undefined) {
          dataWithoutMembers.guestName = primary.fullName;
        }
        if (dataWithoutMembers.email === undefined) {
          dataWithoutMembers.email = primary.email;
        }
        if (dataWithoutMembers.dietaryNotes === undefined) {
          dataWithoutMembers.dietaryNotes = mergeDietaryNotes(
            normalizedMembers.map((m) => m.dietaryNotes)
          );
        }
        const companions = normalizedMembers.slice(1);
        dataWithoutMembers.plusOneAllocations = companions.length;
        const firstNamedCompanion =
          companions.find((c) => !isPlaceholderPlusOneName(c.fullName)) ?? null;
        dataWithoutMembers.plusOneFirstName = firstNamedCompanion?.firstName ?? null;
        dataWithoutMembers.plusOneLastName = firstNamedCompanion?.lastName ?? null;
      }

      const processedData = normalizePartialInvitationFields(dataWithoutMembers);

      if (processedData.code !== undefined) {
        const normalizedCode = normalizeInvitationCode(processedData.code);
        if (!normalizedCode) {
          throw new Error('Validation Error: Code cannot be empty.');
        }
        processedData.code = normalizedCode;
        const existing = await txRepo.client.invitationCode.findUnique({
          where: { code: normalizedCode },
        });
        if (existing && existing.id !== id) {
          throw new Error(
            `Validation Error: Invitation code "${normalizedCode}" is already in use.`
          );
        }
      }

      const hasExplicitPlusOneColumns =
        'plusOneFirstName' in processedData || 'plusOneLastName' in processedData;
      let legacyCompanionSyncByInviteId: Map<string, LegacyCompanionSyncHint> | undefined;

      if (
        hasExplicitPlusOneColumns &&
        typeof txRepo.client?.invitationCode?.findUnique === 'function'
      ) {
        const existingInvite = await txRepo.client.invitationCode.findUnique({
          where: { id },
        });
        const oldCompanion0 = [existingInvite?.plusOneFirstName, existingInvite?.plusOneLastName]
          .filter(Boolean)
          .join(' ')
          .trim();
        const nextFirst =
          'plusOneFirstName' in processedData
            ? (processedData.plusOneFirstName as string | null)
            : (existingInvite?.plusOneFirstName ?? null);
        const nextLast =
          'plusOneLastName' in processedData
            ? (processedData.plusOneLastName as string | null)
            : (existingInvite?.plusOneLastName ?? null);
        const nextCompanion0 = [nextFirst, nextLast].filter(Boolean).join(' ').trim();
        legacyCompanionSyncByInviteId = new Map([
          [id, { oldCompanion0, nextCompanion0 }],
        ]);
      }

      const record = await txRepo.update(id, processedData);

      let didMutateHouseholdIdentity = false;
      if (normalizedMembers && normalizedMembers.length > 0) {
        didMutateHouseholdIdentity = true;
        const syncedMembers = await reconcileHouseholdMembersInTx(
          txRepo.client,
          record.id,
          normalizedMembers
        );
        const projected = await projectHouseholdScalarsInTx(txRepo.client, record.id, {
          syncExtraPlusOneNames: true,
        });
        if (projected?.record) {
          Object.assign(record, projected.record);
        } else if (syncedMembers.length > 0) {
          record.members = syncedMembers;
        }
      } else if (
        typeof txRepo.client?.householdMember?.findMany === 'function' &&
        ('guestName' in processedData ||
          'email' in processedData ||
          'dietaryNotes' in processedData ||
          'plusOneAllocations' in processedData ||
          'plusOneFirstName' in processedData ||
          'plusOneLastName' in processedData ||
          'tableId' in processedData ||
          'seatNumber' in processedData)
      ) {
        didMutateHouseholdIdentity = true;
        const existingMembers: HouseholdMemberDTO[] = await txRepo.client.householdMember.findMany({
          where: { invitationCodeId: record.id },
          orderBy: { displayOrder: 'asc' },
        });
        const desired = buildDesiredMembersFromExistingAndScalarPatch(existingMembers, record, {
          hasGuestName: 'guestName' in processedData,
          hasEmail: 'email' in processedData,
          hasDietaryNotes: 'dietaryNotes' in processedData,
          hasPlusOneAllocations: 'plusOneAllocations' in processedData,
          hasPlusOneNames:
            'plusOneFirstName' in processedData || 'plusOneLastName' in processedData,
          hasTableCleared: 'tableId' in processedData && record.tableId === null,
          hasSeatNumber: 'seatNumber' in processedData,
        });
        await reconcileHouseholdMembersInTx(txRepo.client, record.id, desired);
        const projected = await projectHouseholdScalarsInTx(txRepo.client, record.id, {
          syncExtraPlusOneNames: false,
        });
        if (projected?.record) {
          Object.assign(record, projected.record);
        } else if (projected?.members) {
          record.members = projected.members;
        }
      }

      const extraObj = parseExtraFields(record.extraFields);
      const hasExistingLegacyCompanionProjection =
        Array.isArray(extraObj.plusOneNames) || Array.isArray(extraObj.eventRsvps);
      const hasPrimaryNameChange =
        'guestName' in processedData ||
        (normalizedMembers !== undefined && normalizedMembers.length > 0);
      const hasCompanionNameChange =
        hasExplicitPlusOneColumns ||
        (normalizedMembers !== undefined && normalizedMembers.length > 0);
      const touchesSyncedIdentityFields =
        didMutateHouseholdIdentity ||
        'guestName' in processedData ||
        'plusOneFirstName' in processedData ||
        'plusOneLastName' in processedData ||
        'plusOneAllocations' in processedData ||
        'extraFields' in processedData;

      if (touchesSyncedIdentityFields) {
        const resyncedById = await reconcileAndResyncInvitationRsvpsInTx(
          txRepo.client,
          [record.id],
          author,
          {
            legacyCompanionSyncByInviteId,
            syncLegacyPrimaryProjection: hasPrimaryNameChange,
            syncLegacyCompanionProjection:
              hasCompanionNameChange && hasExistingLegacyCompanionProjection,
          }
        );
        const resynced = resyncedById.get(record.id);
        if (resynced) {
          const preservedMembers = record.members;
          Object.assign(record, resynced);
          if (preservedMembers) {
            record.members = preservedMembers;
          }
        }
      }

      await this.createSnapshot(record.id, record, author, txRepo.client);
      return record;
    });
  }

  async updateBatch(
    ids: string[],
    data: Partial<InvitationCodeDTO> & Record<string, unknown>,
    author: string = 'Admin'
  ): Promise<InvitationCodeDTO[]> {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new Error('Validation Error: At least one ID is required.');
    }
    if (ids.length > 100) {
      throw new Error('Validation Error: Maximum of 100 items allowed per batch request.');
    }

    return this.repo.transaction(async (txRepo) => {
      if (
        data &&
        typeof data === 'object' &&
        !Array.isArray(data) &&
        'members' in data &&
        data.members !== undefined
      ) {
        throw new Error(
          'Validation Error: Household members cannot be updated in batch operations.'
        );
      }

      const validated = await this.validate(data, txRepo.client, 'update');
      delete validated.members;
      if (!this.hasDefinedUpdateKeys(validated)) {
        throw new Error(
          'Validation Error: At least one valid field is required for batch update.'
        );
      }

      const processedData = normalizePartialInvitationFields(validated);

      if (processedData.code !== undefined) {
        if (ids.length > 1) {
          throw new Error(
            'Validation Error: Invitation code cannot be shared across multiple guest records.'
          );
        }
        const normalizedCode = normalizeInvitationCode(processedData.code);
        if (!normalizedCode) {
          throw new Error('Validation Error: Code cannot be empty.');
        }
        processedData.code = normalizedCode;
        const existing = await txRepo.client.invitationCode.findUnique({
          where: { code: normalizedCode },
        });
        if (existing && existing.id !== ids[0]) {
          throw new Error(
            `Validation Error: Invitation code "${normalizedCode}" is already in use.`
          );
        }
      }

      let records: InvitationCodeDTO[];
      if (typeof txRepo.updateManyAndReturn === 'function') {
        records = await txRepo.updateManyAndReturn({
          where: { id: { in: ids } },
          data: processedData,
        });
      } else if (typeof txRepo.model?.updateManyAndReturn === 'function') {
        records = await txRepo.model.updateManyAndReturn({
          where: { id: { in: ids } },
          data: processedData,
        });
      } else if (typeof txRepo.updateMany === 'function') {
        await txRepo.updateMany({
          where: { id: { in: ids } },
          data: processedData,
        });
        records = await txRepo.findMany({
          where: { id: { in: ids } },
        });
      } else if (typeof txRepo.model?.updateMany === 'function') {
        await txRepo.model.updateMany({
          where: { id: { in: ids } },
          data: processedData,
        });
        records = await txRepo.findMany({
          where: { id: { in: ids } },
        });
      } else {
        records = await Promise.all(ids.map((id) => txRepo.update(id, processedData)));
      }

      if (
        typeof txRepo.client?.householdMember?.findMany === 'function' &&
        ('guestName' in processedData ||
          'email' in processedData ||
          'dietaryNotes' in processedData ||
          'plusOneAllocations' in processedData ||
          'plusOneFirstName' in processedData ||
          'plusOneLastName' in processedData ||
          'tableId' in processedData ||
          'seatNumber' in processedData)
      ) {
        const validRecords = records.filter(
          (rec): rec is InvitationCodeDTO & { id: string } => Boolean(rec?.id)
        );
        if (validRecords.length > 0) {
          const validIds = validRecords.map((rec) => rec.id);
          const allExistingMembers: HouseholdMemberDTO[] =
            await txRepo.client.householdMember.findMany({
              where: { invitationCodeId: { in: validIds } },
              orderBy: { displayOrder: 'asc' },
            });
          const existingMembersByInviteId = new Map<string, HouseholdMemberDTO[]>();
          for (const member of allExistingMembers) {
            if (!member.invitationCodeId) continue;
            const list = existingMembersByInviteId.get(member.invitationCodeId);
            if (list) list.push(member);
            else existingMembersByInviteId.set(member.invitationCodeId, [member]);
          }

          const desiredByInvitationId = new Map<string, NormalizedHouseholdMemberInput[]>();
          const invitationsById = new Map<string, InvitationCodeDTO>();
          for (const rec of validRecords) {
            invitationsById.set(rec.id, rec);
            const desired = buildDesiredMembersFromExistingAndScalarPatch(
              existingMembersByInviteId.get(rec.id) ?? [],
              rec,
              {
                hasGuestName: 'guestName' in processedData,
                hasEmail: 'email' in processedData,
                hasDietaryNotes: 'dietaryNotes' in processedData,
                hasPlusOneAllocations: 'plusOneAllocations' in processedData,
                hasPlusOneNames:
                  'plusOneFirstName' in processedData || 'plusOneLastName' in processedData,
                hasTableCleared: 'tableId' in processedData && rec.tableId === null,
                hasSeatNumber: 'seatNumber' in processedData,
              }
            );
            desiredByInvitationId.set(rec.id, desired);
          }

          const reconciledByInviteId = await reconcileHouseholdMembersBatchInTx(
            txRepo.client,
            desiredByInvitationId,
            existingMembersByInviteId
          );
          const projectedByInviteId = await projectHouseholdScalarsBatchInTx(
            txRepo.client,
            invitationsById,
            reconciledByInviteId
          );
          for (const rec of validRecords) {
            const projected = projectedByInviteId.get(rec.id);
            if (projected) {
              Object.assign(rec, projected.scalars);
              rec.members = projected.members;
            }
          }

          const resyncedById = await reconcileAndResyncInvitationRsvpsInTx(
            txRepo.client,
            validIds,
            author,
            {
              syncLegacyPrimaryProjection: 'guestName' in processedData,
            }
          );
          for (const rec of validRecords) {
            const resynced = resyncedById.get(rec.id);
            if (resynced) {
              const preservedMembers = rec.members;
              Object.assign(rec, resynced);
              if (preservedMembers) {
                rec.members = preservedMembers;
              }
            }
          }
        }
      }

      await this.createBatchSnapshots(records, author, txRepo.client);
      return records;
    });
  }

  private buildBatchUpdateData(
    row: BatchInvitationCodeRecord,
    normalized: NormalizedInvitationCodeRecord
  ): Record<string, unknown> {
    const updateData: Record<string, unknown> = { guestName: normalized.guestName };
    if (row.email !== undefined) updateData.email = normalized.email;
    if (row.addressLine1 !== undefined) updateData.addressLine1 = normalized.addressLine1;
    if (row.addressLine2 !== undefined) updateData.addressLine2 = normalized.addressLine2;
    if (row.city !== undefined) updateData.city = normalized.city;
    if (row.state !== undefined) updateData.state = normalized.state;
    if (row.zipCode !== undefined) updateData.zipCode = normalized.zipCode;
    if (row.country !== undefined) updateData.country = normalized.country;
    if (row.dietaryNotes !== undefined) updateData.dietaryNotes = normalized.dietaryNotes;
    if (row.plusOneAllocations !== undefined && normalized.plusOneAllocations !== undefined) {
      updateData.plusOneAllocations = normalized.plusOneAllocations;
    }
    if (row.plusOneFirstName !== undefined) updateData.plusOneFirstName = normalized.plusOneFirstName;
    if (row.plusOneLastName !== undefined) updateData.plusOneLastName = normalized.plusOneLastName;
    if (row.householdName !== undefined) updateData.householdName = normalized.householdName;
    if (row.partyGroup !== undefined) updateData.partyGroup = normalized.partyGroup;
    if (row.partyTags !== undefined) updateData.partyTags = normalized.partyTags;
    if (row.extraFields !== undefined) {
      const sanitizedExtra = sanitizeBatchUpdateExtraFields(
        normalized.extraFields as Record<string, unknown> | null | undefined
      );
      if (sanitizedExtra) {
        updateData.extraFields = sanitizedExtra;
      }
    }
    return updateData;
  }

  private async fetchBatchMatchCandidates(
    client: BatchCandidateLookupClient,
    normalizedRows: ReadonlyArray<NormalizedInvitationCodeRecord>
  ): Promise<BatchMatchCandidateRecord[]> {
    const { codes, emails, guestNames } = extractBatchLookupCandidates(normalizedRows);
    if (codes.length === 0 && emails.length === 0 && guestNames.length === 0) {
      return [];
    }

    const codeChunks = chunkArray(codes, BULK_SQL_VALUES_CHUNK_SIZE);
    const emailChunks = chunkArray(emails, BULK_SQL_VALUES_CHUNK_SIZE);
    const guestNameChunks = chunkArray(guestNames, BULK_SQL_VALUES_CHUNK_SIZE);
    const totalChunks = Math.max(codeChunks.length, emailChunks.length, guestNameChunks.length);

    const dedupedById = new Map<string, BatchMatchCandidateRecord>();
    const unkeyedRecords: BatchMatchCandidateRecord[] = [];

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const orClauses: Prisma.InvitationCodeWhereInput[] = [];
      const codeChunk = codeChunks[chunkIndex];
      const emailChunk = emailChunks[chunkIndex];
      const guestNameChunk = guestNameChunks[chunkIndex];

      if (codeChunk && codeChunk.length > 0) {
        orClauses.push({ code: { in: codeChunk } });
      }
      if (emailChunk && emailChunk.length > 0) {
        orClauses.push({ email: { in: emailChunk, mode: 'insensitive' } });
      }
      if (guestNameChunk && guestNameChunk.length > 0) {
        orClauses.push({ guestName: { in: guestNameChunk, mode: 'insensitive' } });
      }

      if (orClauses.length === 0) {
        continue;
      }

      const chunkRecords = await client.invitationCode.findMany({
        where: { OR: orClauses },
        select: BATCH_MATCH_CANDIDATE_SELECT,
      });

      for (const rec of chunkRecords) {
        if (rec.id) {
          if (!dedupedById.has(rec.id)) {
            dedupedById.set(rec.id, rec);
          }
        } else {
          unkeyedRecords.push(rec);
        }
      }
    }

    return unkeyedRecords.length > 0
      ? [...dedupedById.values(), ...unkeyedRecords]
      : Array.from(dedupedById.values());
  }

  async importBatch(
    records: BatchInvitationCodeRecord[],
    collisionStrategy: InvitationCollisionStrategy = 'skip',
    author: string = 'Admin'
  ) {
    if (!Array.isArray(records) || records.length === 0) {
      throw new Error('Validation Error: Records array cannot be empty.');
    }

    return executeInTransaction(this.repo.client, async (tx: Prisma.TransactionClient) => {
      for (let i = 0; i < records.length; i++) {
        const errors = validateInvitationGuestFields(records[i], {
          mode: 'batch',
          rowNumber: i + 1,
        });
        if (errors.length > 0) {
          throw new Error(errors[0]);
        }
      }

      const normalizedRows = records.map((r) => normalizeBatchInvitationRecord(r));
      const existingDbRecords = await this.fetchBatchMatchCandidates(tx, normalizedRows);
      const { dbCodeMap, matches } = resolveBatchGuestMatches(normalizedRows, existingDbRecords);

      let imported = 0;
      let skipped = 0;
      let updated = 0;
      const seenBatchCodes = new Set<string>();
      const allKnownCodes = new Set<string>(dbCodeMap.keys());
      const toCreate: Prisma.InvitationCodeCreateManyInput[] = [];
      const generatedCreateItems: Prisma.InvitationCodeCreateManyInput[] = [];
      const toUpdate: Array<{ id: string; data: Record<string, unknown> }> = [];
      const createdMembersByCode = new Map<string, NormalizedHouseholdMemberInput[]>();
      const updatedMembersById = new Map<string, NormalizedHouseholdMemberInput[]>();

      for (let i = 0; i < records.length; i++) {
        const row = records[i];
        const normalized = normalizedRows[i];
        const guestName = normalized.guestName;
        let code = normalized.code;
        let wasRandomlyGenerated = false;

        if (!code && matches[i]?.matchedRecord) {
          code = matches[i].matchedRecord!.code;
        }

        if (!code) {
          let newCode = '';
          let attempts = 0;
          while (attempts < 20) {
            const candidate = generateRandomCode();
            if (!allKnownCodes.has(candidate)) {
              newCode = candidate;
              break;
            }
            attempts++;
          }
          if (!newCode) {
            throw new Error('Failed to generate a unique invitation code for ' + guestName);
          }
          code = newCode;
          wasRandomlyGenerated = true;
          allKnownCodes.add(code);
        }

        const existsInDb = dbCodeMap.has(code);
        const existsInBatch = seenBatchCodes.has(code);

        if (collisionStrategy === 'reject' && (existsInDb || existsInBatch)) {
          throw new Error(`Duplicate invitation code found: ${code}`);
        }

        if (existsInBatch) {
          if (collisionStrategy === 'skip') {
            skipped++;
            continue;
          } else if (collisionStrategy === 'update') {
            if (existsInDb) {
              const existingRecord = dbCodeMap.get(code)!;
              toUpdate.push({
                id: existingRecord.id,
                data: this.buildBatchUpdateData(row, normalized),
              });
              if (normalized.members && normalized.members.length > 0) {
                updatedMembersById.set(existingRecord.id, normalized.members);
              }
              updated++;
            }
            continue;
          }
        }

        seenBatchCodes.add(code);
        allKnownCodes.add(code);

        if (existsInDb) {
          if (collisionStrategy === 'skip') {
            skipped++;
          } else if (collisionStrategy === 'update') {
            const existingRecord = dbCodeMap.get(code)!;
            toUpdate.push({
              id: existingRecord.id,
              data: this.buildBatchUpdateData(row, normalized),
            });
            if (normalized.members && normalized.members.length > 0) {
              updatedMembersById.set(existingRecord.id, normalized.members);
            }
            updated++;
          }
        } else {
          const desiredForCreate =
            normalized.members && normalized.members.length > 0
              ? normalized.members
              : buildSynthesizedMemberInputsFromRecord({
                guestName: normalized.guestName,
                email: normalized.email,
                dietaryNotes: normalized.dietaryNotes,
                partyTags: normalized.partyTags,
                plusOneAllocations: normalized.plusOneAllocations ?? 0,
                plusOneFirstName: normalized.plusOneFirstName,
                plusOneLastName: normalized.plusOneLastName,
                extraFields: normalized.extraFields,
              });
          const desiredCompanions = desiredForCreate.slice(1);
          const firstNamedComp =
            desiredCompanions.find((c) => !isPlaceholderPlusOneName(c.fullName)) ?? null;
          const createItem: Prisma.InvitationCodeCreateManyInput = {
            guestName: desiredForCreate[0]?.fullName || guestName,
            code,
            email: normalized.email ?? desiredForCreate[0]?.email ?? null,
            addressLine1: normalized.addressLine1,
            addressLine2: normalized.addressLine2,
            city: normalized.city,
            state: normalized.state,
            zipCode: normalized.zipCode,
            country: normalized.country,
            dietaryNotes:
              normalized.dietaryNotes ??
              mergeDietaryNotes(desiredForCreate.map((m) => m.dietaryNotes)),
            plusOneAllocations: desiredCompanions.length,
            plusOneFirstName:
              normalized.members && normalized.members.length > 0
                ? (firstNamedComp?.firstName ?? null)
                : normalized.plusOneFirstName,
            plusOneLastName:
              normalized.members && normalized.members.length > 0
                ? (firstNamedComp?.lastName ?? null)
                : normalized.plusOneLastName,
            householdName: normalized.householdName,
            partyGroup: normalized.partyGroup,
            partyTags: normalized.partyTags,
            searchNameKeys: computeGuestSearchNameKeys({
              guestName: desiredForCreate[0]?.fullName || guestName,
              plusOneFirstName:
                normalized.members && normalized.members.length > 0
                  ? (firstNamedComp?.firstName ?? null)
                  : normalized.plusOneFirstName,
              plusOneLastName:
                normalized.members && normalized.members.length > 0
                  ? (firstNamedComp?.lastName ?? null)
                  : normalized.plusOneLastName,
              members: desiredForCreate,
            }),
            extraFields: (normalized.extraFields as Prisma.InputJsonValue | null) ?? undefined,
            used: false,
          };
          toCreate.push(createItem);
          if (wasRandomlyGenerated) {
            generatedCreateItems.push(createItem);
          }
          createdMembersByCode.set(code, desiredForCreate);
          imported++;
        }
      }

      if (generatedCreateItems.length > 0) {
        let pendingItems = generatedCreateItems;
        let collisionRounds = 0;
        const maxCollisionRounds = 20;

        while (pendingItems.length > 0) {
          const codesToCheck = pendingItems.map((item) => item.code);
          const codesToCheckSet = new Set(codesToCheck);
          const collidingCodes = new Set<string>();

          for (const codeChunk of chunkArray(codesToCheck, BULK_SQL_VALUES_CHUNK_SIZE)) {
            const existingCollisions = await tx.invitationCode.findMany({
              where: { code: { in: codeChunk } },
              select: { code: true },
            });
            for (const existing of existingCollisions) {
              const upperCode = existing.code ? existing.code.trim().toUpperCase() : '';
              if (!upperCode) continue;
              allKnownCodes.add(upperCode);
              if (codesToCheckSet.has(upperCode)) {
                collidingCodes.add(upperCode);
              }
            }
          }

          if (collidingCodes.size === 0) {
            break;
          }

          collisionRounds++;
          if (collisionRounds >= maxCollisionRounds) {
            const firstColliding = pendingItems.find((item) => collidingCodes.has(item.code));
            throw new Error(
              'Failed to generate a unique invitation code for ' +
                (firstColliding?.guestName || 'guest')
            );
          }

          const nextPending: Prisma.InvitationCodeCreateManyInput[] = [];
          for (const item of pendingItems) {
            if (!collidingCodes.has(item.code)) {
              continue;
            }
            const oldCode = item.code;
            let replacementCode = '';
            let attempts = 0;
            while (attempts < 20) {
              const candidate = generateRandomCode();
              if (!allKnownCodes.has(candidate)) {
                replacementCode = candidate;
                break;
              }
              attempts++;
            }
            if (!replacementCode) {
              throw new Error('Failed to generate a unique invitation code for ' + item.guestName);
            }
            allKnownCodes.add(replacementCode);
            item.code = replacementCode;
            const members = createdMembersByCode.get(oldCode);
            if (members) {
              createdMembersByCode.delete(oldCode);
              createdMembersByCode.set(replacementCode, members);
            }
            nextPending.push(item);
          }
          pendingItems = nextPending;
        }
      }

      if (toCreate.length > 0) {
        await tx.invitationCode.createMany({
          data: toCreate,
        });

        const txMemberDelegate = (
          tx as unknown as {
            householdMember?: {
              createMany?: (args: { data: Array<Record<string, unknown>> }) => Promise<unknown>;
            };
          }
        )?.householdMember;

        if (typeof txMemberDelegate?.createMany === 'function') {
          const insertedCodes = Array.from(createdMembersByCode.keys());
          const insertedRecords = await tx.invitationCode.findMany({
            where: { code: { in: insertedCodes } },
            select: { id: true, code: true },
          });
          const memberCreateRows: Array<Record<string, unknown>> = [];
          for (const inserted of insertedRecords) {
            const desired = createdMembersByCode.get(inserted.code);
            if (!desired || desired.length === 0) continue;
            desired.forEach((m, idx) => {
              memberCreateRows.push({
                invitationCodeId: inserted.id,
                fullName: m.fullName,
                firstName: m.firstName,
                lastName: m.lastName,
                role: idx === 0 && !desired.some((d) => d.role === 'PRIMARY') ? 'PRIMARY' : m.role,
                email: m.email,
                phone: m.phone,
                dietaryNotes: m.dietaryNotes,
                tags: m.tags,
                displayOrder: idx,
                seatNumber: m.seatNumber ?? null,
              });
            });
          }
          if (memberCreateRows.length > 0) {
            await txMemberDelegate.createMany({ data: memberCreateRows });
          }
        }
      }

      if (toUpdate.length > 0) {
        // Consolidate updates by record ID in case multiple rows target the same invitation code
        const updatesById = new Map<string, Record<string, unknown>>();
        for (const item of toUpdate) {
          const existing = updatesById.get(item.id);
          if (existing) {
            const prevExtra =
              existing.extraFields &&
              typeof existing.extraFields === 'object' &&
              !Array.isArray(existing.extraFields)
                ? (existing.extraFields as Record<string, unknown>)
                : undefined;
            const nextExtra =
              item.data.extraFields &&
              typeof item.data.extraFields === 'object' &&
              !Array.isArray(item.data.extraFields)
                ? (item.data.extraFields as Record<string, unknown>)
                : undefined;
            Object.assign(existing, item.data);
            if (prevExtra && nextExtra) {
              existing.extraFields = { ...prevExtra, ...nextExtra };
            } else if (prevExtra && !('extraFields' in item.data)) {
              existing.extraFields = prevExtra;
            }
          } else {
            updatesById.set(item.id, { ...item.data });
          }
        }

        const rows = Array.from(updatesById.entries()).map(([id, d]) => {
          return Prisma.sql`(
            ${id}::text,
            ${d.guestName}::text,
            ${'email' in d ? d.email : null}::text,
            ${'email' in d}::boolean,
            ${'addressLine1' in d ? d.addressLine1 : null}::text,
            ${'addressLine1' in d}::boolean,
            ${'addressLine2' in d ? d.addressLine2 : null}::text,
            ${'addressLine2' in d}::boolean,
            ${'city' in d ? d.city : null}::text,
            ${'city' in d}::boolean,
            ${'state' in d ? d.state : null}::text,
            ${'state' in d}::boolean,
            ${'zipCode' in d ? d.zipCode : null}::text,
            ${'zipCode' in d}::boolean,
            ${'country' in d ? d.country : null}::text,
            ${'country' in d}::boolean,
            ${'dietaryNotes' in d ? d.dietaryNotes : null}::text,
            ${'dietaryNotes' in d}::boolean,
            ${'plusOneAllocations' in d ? d.plusOneAllocations : null}::integer,
            ${'plusOneAllocations' in d}::boolean,
            ${'plusOneFirstName' in d ? d.plusOneFirstName : null}::text,
            ${'plusOneFirstName' in d}::boolean,
            ${'plusOneLastName' in d ? d.plusOneLastName : null}::text,
            ${'plusOneLastName' in d}::boolean,
            ${'householdName' in d ? d.householdName : null}::text,
            ${'householdName' in d}::boolean,
            ${'partyGroup' in d ? d.partyGroup : null}::text,
            ${'partyGroup' in d}::boolean,
            ${'partyTags' in d ? d.partyTags : null}::text[],
            ${'partyTags' in d}::boolean,
            ${'extraFields' in d && d.extraFields !== null && d.extraFields !== undefined ? JSON.stringify(d.extraFields) : null}::jsonb,
            ${'extraFields' in d}::boolean
          )`;
        });

        const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));

        for (const chunkRows of chunkArray(rows)) {
          const values = Prisma.join(chunkRows, ', ');
          const bulkUpdateQuery = Prisma.sql`
            UPDATE ${invitationCodeTable} AS t
            SET
              "guestName" = COALESCE(v."guestName", t."guestName"),
              "email" = CASE WHEN v."has_email" THEN v."email" ELSE t."email" END,
              "addressLine1" = CASE WHEN v."has_addressLine1" THEN v."addressLine1" ELSE t."addressLine1" END,
              "addressLine2" = CASE WHEN v."has_addressLine2" THEN v."addressLine2" ELSE t."addressLine2" END,
              "city" = CASE WHEN v."has_city" THEN v."city" ELSE t."city" END,
              "state" = CASE WHEN v."has_state" THEN v."state" ELSE t."state" END,
              "zipCode" = CASE WHEN v."has_zipCode" THEN v."zipCode" ELSE t."zipCode" END,
              "country" = CASE WHEN v."has_country" THEN v."country" ELSE t."country" END,
              "dietaryNotes" = CASE WHEN v."has_dietaryNotes" THEN v."dietaryNotes" ELSE t."dietaryNotes" END,
              "plusOneAllocations" = CASE WHEN v."has_plusOneAllocations" THEN v."plusOneAllocations" ELSE t."plusOneAllocations" END,
              "plusOneFirstName" = CASE WHEN v."has_plusOneFirstName" THEN v."plusOneFirstName" ELSE t."plusOneFirstName" END,
              "plusOneLastName" = CASE WHEN v."has_plusOneLastName" THEN v."plusOneLastName" ELSE t."plusOneLastName" END,
              "householdName" = CASE WHEN v."has_householdName" THEN v."householdName" ELSE t."householdName" END,
              "partyGroup" = CASE WHEN v."has_partyGroup" THEN v."partyGroup" ELSE t."partyGroup" END,
              "partyTags" = CASE WHEN v."has_partyTags" THEN v."partyTags" ELSE t."partyTags" END,
              "extraFields" = CASE
                WHEN v."has_extraFields" AND v."extraFields" IS NOT NULL AND jsonb_typeof(v."extraFields") = 'object' THEN
                  (
                    CASE
                      WHEN t."extraFields" IS NOT NULL AND jsonb_typeof(t."extraFields") = 'object'
                        THEN t."extraFields"
                      ELSE '{}'::jsonb
                    END
                  ) || (
                    CASE
                      WHEN t."used" = true
                        OR (
                          t."extraFields" IS NOT NULL
                          AND jsonb_typeof(t."extraFields") = 'object'
                          AND (
                            (t."extraFields" -> 'attendanceStatus') IS NOT NULL
                            OR jsonb_typeof(t."extraFields" -> 'plusOneNames') = 'array'
                          )
                        )
                        THEN (v."extraFields" - 'plusOneNames')
                      ELSE v."extraFields"
                    END
                  )
                ELSE t."extraFields"
              END,
              "updatedAt" = NOW()
            FROM (VALUES ${values}) AS v(
              "id",
              "guestName",
              "email",
              "has_email",
              "addressLine1",
              "has_addressLine1",
              "addressLine2",
              "has_addressLine2",
              "city",
              "has_city",
              "state",
              "has_state",
              "zipCode",
              "has_zipCode",
              "country",
              "has_country",
              "dietaryNotes",
              "has_dietaryNotes",
              "plusOneAllocations",
              "has_plusOneAllocations",
              "plusOneFirstName",
              "has_plusOneFirstName",
              "plusOneLastName",
              "has_plusOneLastName",
              "householdName",
              "has_householdName",
              "partyGroup",
              "has_partyGroup",
              "partyTags",
              "has_partyTags",
              "extraFields",
              "has_extraFields"
            )
            WHERE t."id" = v."id"
          `;

          await tx.$executeRaw(bulkUpdateQuery);
        }

        const txUpdateMemberDelegate = (
          tx as unknown as {
            householdMember?: {
              findMany?: (args: {
                where: { invitationCodeId: string | { in: string[] } };
                orderBy: { displayOrder: 'asc' };
              }) => Promise<HouseholdMemberDTO[]>;
            };
          }
        )?.householdMember;

        if (typeof txUpdateMemberDelegate?.findMany === 'function') {
          const updatedIds = Array.from(updatesById.keys());
          const refreshedById = new Map<string, InvitationCodeDTO>();

          if (typeof tx.invitationCode?.findMany === 'function') {
            const refreshedRows = (await tx.invitationCode.findMany({
              where: { id: { in: updatedIds } },
            })) as unknown as InvitationCodeDTO[];
            for (const row of refreshedRows) {
              refreshedById.set(row.id, row);
            }
          } else if (typeof tx.invitationCode?.findUnique === 'function') {
            for (const updatedId of updatedIds) {
              const refreshed = (await tx.invitationCode.findUnique({
                where: { id: updatedId },
              })) as unknown as InvitationCodeDTO | null;
              if (refreshed) {
                refreshedById.set(updatedId, refreshed);
              }
            }
          }

          const allExistingMembers = await txUpdateMemberDelegate.findMany({
            where: { invitationCodeId: { in: updatedIds } },
            orderBy: { displayOrder: 'asc' },
          });
          const existingMembersByInviteId = new Map<string, HouseholdMemberDTO[]>();
          for (const member of allExistingMembers) {
            if (!member.invitationCodeId) continue;
            const list = existingMembersByInviteId.get(member.invitationCodeId);
            if (list) list.push(member);
            else existingMembersByInviteId.set(member.invitationCodeId, [member]);
          }

          const desiredByInvitationId = new Map<string, NormalizedHouseholdMemberInput[]>();
          for (const [updatedId, patchData] of updatesById.entries()) {
            const explicitMembers = updatedMembersById.get(updatedId);
            if (explicitMembers && explicitMembers.length > 0) {
              desiredByInvitationId.set(updatedId, explicitMembers);
            } else {
              const refreshed = refreshedById.get(updatedId);
              if (refreshed) {
                desiredByInvitationId.set(
                  updatedId,
                  buildDesiredMembersFromExistingAndScalarPatch(
                    existingMembersByInviteId.get(updatedId) ?? [],
                    refreshed,
                    {
                      hasGuestName: 'guestName' in patchData,
                      hasEmail: 'email' in patchData,
                      hasDietaryNotes: 'dietaryNotes' in patchData,
                      hasPlusOneAllocations: 'plusOneAllocations' in patchData,
                      hasPlusOneNames:
                        'plusOneFirstName' in patchData || 'plusOneLastName' in patchData,
                    }
                  )
                );
              }
            }
          }

          const reconciledByInviteId = await reconcileHouseholdMembersBatchInTx(
            tx,
            desiredByInvitationId,
            existingMembersByInviteId
          );
          await projectHouseholdScalarsBatchInTx(tx, refreshedById, reconciledByInviteId);
          await reconcileAndResyncInvitationRsvpsInTx(tx, updatedIds, author, {
            syncLegacyPrimaryProjection: true,
          });
        }
      }

      await createAuditSnapshot(
        'InvitationCode',
        'batch_import',
        { total: records.length, imported, skipped, updated, collisionStrategy },
        author,
        tx
      );

      return {
        success: true,
        count: records.length,
        imported,
        skipped,
        updated,
      };
    });
  }

  async dryRunValidateBatch(
    records: BatchInvitationCodeRecord[],
    collisionStrategy: InvitationCollisionStrategy = 'skip'
  ): Promise<DryRunValidationResponse> {
    if (!Array.isArray(records) || records.length === 0) {
      throw new Error('Validation Error: Records array cannot be empty.');
    }

    const normalizedRows = records.map((r) => normalizeBatchInvitationRecord(r));
    const existingDbRecords = await this.fetchBatchMatchCandidates(this.repo.client, normalizedRows);
    const { dbCodeMap, matches } = resolveBatchGuestMatches(normalizedRows, existingDbRecords);

    const batchCodeFreq = new Map<string, number>();
    const effectiveCodeFreq = new Map<string, number>();
    for (let i = 0; i < normalizedRows.length; i++) {
      const explicitCode = normalizedRows[i].code;
      if (explicitCode) {
        batchCodeFreq.set(explicitCode, (batchCodeFreq.get(explicitCode) || 0) + 1);
      }
      const effectiveCode = explicitCode || matches[i]?.matchedRecord?.code || '';
      if (effectiveCode) {
        effectiveCodeFreq.set(effectiveCode, (effectiveCodeFreq.get(effectiveCode) || 0) + 1);
      }
    }

    const rows: DryRunValidatedRow[] = [];
    let validCount = 0;
    let invalidCount = 0;
    let duplicateCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let createdCount = 0;

    for (let i = 0; i < records.length; i++) {
      const normalized = normalizedRows[i];
      const matchInfo = matches[i];
      const { errors, fieldErrors } = validateInvitationGuestFieldsWithColumns(normalized, {
        mode: 'row',
      });
      const warnings: string[] = [];
      let resolvedCode = normalized.code;

      const pushCodeError = (msg: string) => {
        errors.push(msg);
        if (!fieldErrors.code) {
          fieldErrors.code = [msg];
        } else {
          fieldErrors.code.push(msg);
        }
      };

      let isDuplicate = false;
      let existingGuestName: string | null = null;
      let actionOutcome: 'create' | 'update' | 'skip' | 'reject' | 'invalid' = 'create';

      if (normalized.code) {
        const isBatchDuplicate = (batchCodeFreq.get(normalized.code) || 0) > 1;
        const existingInDb = dbCodeMap.get(normalized.code);

        if (existingInDb) {
          isDuplicate = true;
          existingGuestName = existingInDb.guestName;
          if (collisionStrategy === 'reject') {
            pushCodeError(
              `Code "${normalized.code}" already exists in database (belongs to "${existingGuestName}").`
            );
            actionOutcome = 'reject';
          } else if (collisionStrategy === 'skip') {
            warnings.push(
              `Code "${normalized.code}" already exists in database for guest "${existingGuestName}". Will be skipped.`
            );
            actionOutcome = 'skip';
          } else if (collisionStrategy === 'update') {
            warnings.push(
              `Code "${normalized.code}" already exists in database for guest "${existingGuestName}". Will be updated.`
            );
            actionOutcome = 'update';
          }
          if ((effectiveCodeFreq.get(normalized.code) || 0) > 1 && collisionStrategy !== 'reject') {
            warnings.push(
              `Multiple rows in this batch resolve to invitation code "${normalized.code}".`
            );
          }
        } else if (isBatchDuplicate) {
          isDuplicate = true;
          pushCodeError(`Duplicate invitation code "${normalized.code}" within batch.`);
          actionOutcome = 'invalid';
        } else {
          actionOutcome = 'create';
        }
      } else if (matchInfo?.matchedRecord) {
        const matched = matchInfo.matchedRecord;
        resolvedCode = matched.code;
        isDuplicate = true;
        existingGuestName = matched.guestName;
        const matchReasonLabel =
          matchInfo.matchedBy === 'email'
            ? 'email'
            : matchInfo.matchedBy === 'name_household'
              ? 'name and household'
              : 'unique name';

        if (collisionStrategy === 'reject') {
          pushCodeError(
            `Matched existing guest "${existingGuestName}" (${resolvedCode}) by ${matchReasonLabel}.`
          );
          actionOutcome = 'reject';
        } else if (collisionStrategy === 'skip') {
          warnings.push(
            `Matched existing guest "${existingGuestName}" (${resolvedCode}) by ${matchReasonLabel}. Will be skipped.`
          );
          actionOutcome = 'skip';
        } else if (collisionStrategy === 'update') {
          warnings.push(
            `Matched existing guest "${existingGuestName}" (${resolvedCode}) by ${matchReasonLabel}. Will be updated.`
          );
          actionOutcome = 'update';
        }

        if ((effectiveCodeFreq.get(resolvedCode) || 0) > 1) {
          if (collisionStrategy === 'reject') {
            pushCodeError(
              `Multiple rows in this batch resolve to invitation code "${resolvedCode}".`
            );
          } else {
            warnings.push(
              `Multiple rows in this batch resolve to invitation code "${resolvedCode}".`
            );
          }
        }
      } else if (matchInfo?.ambiguityWarning) {
        warnings.push(matchInfo.ambiguityWarning);
        actionOutcome = 'create';
      } else {
        warnings.push('Blank code: Auto-generated code will be assigned.');
        actionOutcome = 'create';
      }

      const isValid = errors.length === 0;
      if (!isValid) {
        if (actionOutcome !== 'reject') {
          actionOutcome = 'invalid';
        }
        invalidCount++;
      } else {
        validCount++;
        if (actionOutcome === 'create') createdCount++;
        else if (actionOutcome === 'update') updatedCount++;
        else if (actionOutcome === 'skip') skippedCount++;
      }

      if (isDuplicate) {
        duplicateCount++;
      }

      rows.push({
        rowIndex: i + 1,
        ...normalized,
        code: resolvedCode,
        isValid,
        errors,
        fieldErrors: errors.length > 0 ? fieldErrors : undefined,
        warnings,
        isDuplicate,
        existingGuestName,
        actionOutcome,
      });
    }

    const summary: DryRunValidationSummary = {
      total: records.length,
      validCount,
      invalidCount,
      duplicateCount,
      updatedCount,
      skippedCount,
      createdCount,
    };

    return {
      success: true,
      summary,
      rows,
    };
  }

  async batchUpdateTags(
    ids: string[],
    tags: string[],
    action: 'add' | 'remove' | 'replace' = 'add',
    author: string = 'Admin'
  ): Promise<InvitationCodeDTO[]> {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new Error('Validation Error: IDs array cannot be empty.');
    }
    if (ids.length > 5000) {
      throw new Error('Validation Error: Maximum of 5000 invitation code IDs allowed per batch request.');
    }
    const trimmedIds: string[] = [];
    for (const id of ids) {
      if (typeof id !== 'string' || id.trim() === '') {
        throw new Error('Validation Error: Invalid ID in array.');
      }
      trimmedIds.push(id.trim());
    }
    const uniqueIds = Array.from(new Set(trimmedIds));

    if (action !== 'add' && action !== 'remove' && action !== 'replace') {
      throw new Error('Validation Error: Invalid tag update action.');
    }

    if (!Array.isArray(tags)) {
      throw new Error('Validation Error: Party tags must be an array of strings.');
    }
    const cleanTags = normalizePartyTags(tags, { dedupe: true });
    if ((action === 'add' || action === 'remove') && cleanTags.length === 0) {
      throw new Error(
        'Validation Error: At least one non-empty tag is required when adding or removing tags.'
      );
    }

    return executeInTransaction(this.repo.client, async (tx: Prisma.TransactionClient) => {
      const dbRecords = await tx.invitationCode.findMany({
        where: { id: { in: uniqueIds } },
      });

      if (dbRecords.length === 0) {
        return [];
      }

      const removeSet = action === 'remove' ? new Set(cleanTags) : null;
      const now = new Date();
      const updatedRecords: InvitationCodeDTO[] = dbRecords.map((record) => {
        const existingTags = normalizePartyTags(record.partyTags, { dedupe: true });
        let updatedTags: string[];
        if (action === 'replace') {
          updatedTags = [...cleanTags];
        } else if (removeSet) {
          updatedTags = existingTags.filter((t) => !removeSet.has(t));
        } else {
          updatedTags = Array.from(new Set([...existingTags, ...cleanTags]));
        }

        return {
          ...(record as unknown as InvitationCodeDTO),
          partyTags: updatedTags,
          updatedAt: now,
        };
      });

      const rows = updatedRecords.map((record) =>
        Prisma.sql`(${record.id}::text, ${record.partyTags}::text[])`
      );
      const values = Prisma.join(rows, ', ');
      const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));

      const bulkUpdateQuery = Prisma.sql`
        UPDATE ${invitationCodeTable} AS t
        SET
          "partyTags" = v."partyTags",
          "updatedAt" = NOW()
        FROM (VALUES ${values}) AS v("id", "partyTags")
        WHERE t."id" = v."id"
      `;

      await tx.$executeRaw(bulkUpdateQuery);
      await this.createBatchSnapshots(updatedRecords, author, tx);

      return updatedRecords;
    });
  }

  async batchDelete(ids: string[], author: string = 'Admin') {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new Error('Validation Error: IDs array cannot be empty.');
    }
    for (const id of ids) {
      if (typeof id !== 'string' || id.trim() === '') {
        throw new Error('Validation Error: Invalid ID in array.');
      }
    }

    return executeInTransaction(this.repo.client, async (tx: Prisma.TransactionClient) => {
      await tx.contributor.updateMany({
        where: { invitationCodeId: { in: ids } },
        data: { invitationCodeId: null },
      });
      await tx.subEventAccess.deleteMany({
        where: { invitationCodeId: { in: ids } },
      });
      await tx.subEventRsvp.deleteMany({
        where: { invitationCodeId: { in: ids } },
      });
      await tx.broadcastRecipient.updateMany({
        where: { invitationCodeId: { in: ids } },
        data: { invitationCodeId: null },
      });

      const deleteResult = await tx.invitationCode.deleteMany({
        where: { id: { in: ids } },
      });

      await createAuditSnapshot(
        'InvitationCode',
        'batch_delete',
        { count: deleteResult.count, ids },
        author,
        tx
      );

      return {
        success: true,
        count: deleteResult.count,
      };
    });
  }

  private parseAndValidateMergeIds(
    primaryId: string,
    secondaryIds: string[]
  ): { cleanPrimaryId: string; trimmedSecondaries: string[] } {
    const cleanPrimaryId = typeof primaryId === 'string' ? primaryId.trim() : '';
    if (!cleanPrimaryId) {
      throw new Error('Validation Error: Primary guest ID is required.');
    }
    if (!Array.isArray(secondaryIds) || secondaryIds.length === 0) {
      throw new Error('Validation Error: At least one secondary guest ID is required.');
    }

    const trimmedSecondaries: string[] = [];
    for (const rawId of secondaryIds) {
      if (typeof rawId !== 'string' || rawId.trim() === '') {
        throw new Error('Validation Error: Secondary guest ID cannot be empty.');
      }
      const trimmed = rawId.trim();
      if (trimmed !== cleanPrimaryId && !trimmedSecondaries.includes(trimmed)) {
        trimmedSecondaries.push(trimmed);
      }
    }

    if (trimmedSecondaries.length === 0) {
      throw new Error(
        'Validation Error: At least one distinct secondary guest ID is required to merge.'
      );
    }
    if (trimmedSecondaries.length > 100) {
      throw new Error('Validation Error: Maximum of 100 secondary guest records allowed per merge.');
    }

    return { cleanPrimaryId, trimmedSecondaries };
  }

  private allocateMergedHouseholdChairs(
    survivingEntries: Array<{
      memberId: string;
      candidateSeatNumber: number | null;
      hadExplicitOverride: boolean;
    }>,
    resolvedTableId: string | null,
    tableCapacity: number | null,
    otherOccupiedSeats: ReadonlySet<number>
  ): Map<string, { seatNumber: number | null; remapped: boolean }> {
    const result = new Map<string, { seatNumber: number | null; remapped: boolean }>();
    if (!resolvedTableId || survivingEntries.length === 0) {
      for (const entry of survivingEntries) {
        result.set(entry.memberId, { seatNumber: null, remapped: false });
      }
      return result;
    }

    const safeCapacity =
      typeof tableCapacity === 'number' && Number.isFinite(tableCapacity) && tableCapacity > 0
        ? Math.floor(tableCapacity)
        : 8;
    const occupied = new Set<number>(otherOccupiedSeats);

    const takeNextBoundedSeat = (startAt: number): number | null => {
      for (let s = Math.max(1, startAt); s <= safeCapacity; s++) {
        if (!occupied.has(s)) {
          occupied.add(s);
          return s;
        }
      }
      for (let s = 1; s < Math.max(1, startAt) && s <= safeCapacity; s++) {
        if (!occupied.has(s)) {
          occupied.add(s);
          return s;
        }
      }
      return null;
    };

    const primaryEntry = survivingEntries[0];
    const companionEntries = survivingEntries.slice(1);
    const anyCompanionHasTableSeat = companionEntries.some(
      (ce) => typeof ce.candidateSeatNumber === 'number' && ce.candidateSeatNumber > 0
    );

    // Reserve valid non-colliding companion seats when primary has no candidate seat yet,
    // preventing primary fallback allocation from stealing a companion's existing chair.
    const preReservedCompanionSeats = new Map<string, number>();
    if (
      (primaryEntry.candidateSeatNumber === null || primaryEntry.candidateSeatNumber <= 0) &&
      anyCompanionHasTableSeat
    ) {
      for (const comp of companionEntries) {
        const cand = comp.candidateSeatNumber;
        if (
          typeof cand === 'number' &&
          Number.isInteger(cand) &&
          cand >= 1 &&
          cand <= safeCapacity &&
          !occupied.has(cand)
        ) {
          occupied.add(cand);
          preReservedCompanionSeats.set(comp.memberId, cand);
        }
      }
    }

    let primarySeat: number | null = null;
    let primaryRemapped = false;
    if (
      typeof primaryEntry.candidateSeatNumber === 'number' &&
      Number.isInteger(primaryEntry.candidateSeatNumber) &&
      primaryEntry.candidateSeatNumber >= 1
    ) {
      if (
        primaryEntry.candidateSeatNumber <= safeCapacity &&
        !occupied.has(primaryEntry.candidateSeatNumber)
      ) {
        occupied.add(primaryEntry.candidateSeatNumber);
        primarySeat = primaryEntry.candidateSeatNumber;
      } else {
        primarySeat = takeNextBoundedSeat(1);
        primaryRemapped = primarySeat !== primaryEntry.candidateSeatNumber;
      }
    } else if (anyCompanionHasTableSeat) {
      const firstCompSeat = Array.from(preReservedCompanionSeats.values())[0] ?? 1;
      const adjacentBefore = firstCompSeat - 1;
      if (adjacentBefore >= 1 && !occupied.has(adjacentBefore)) {
        occupied.add(adjacentBefore);
        primarySeat = adjacentBefore;
      } else {
        primarySeat = takeNextBoundedSeat(firstCompSeat + 1);
      }
    }

    result.set(primaryEntry.memberId, { seatNumber: primarySeat, remapped: primaryRemapped });

    const anchorSeat = primarySeat ?? 1;
    for (let cIdx = 0; cIdx < companionEntries.length; cIdx++) {
      const comp = companionEntries[cIdx];
      if (preReservedCompanionSeats.has(comp.memberId)) {
        result.set(comp.memberId, {
          seatNumber: preReservedCompanionSeats.get(comp.memberId)!,
          remapped: false,
        });
        continue;
      }

      const cand = comp.candidateSeatNumber;
      if (cand === null || cand <= 0) {
        result.set(comp.memberId, { seatNumber: null, remapped: false });
        continue;
      }

      if (Number.isInteger(cand) && cand >= 1 && cand <= safeCapacity && !occupied.has(cand)) {
        occupied.add(cand);
        result.set(comp.memberId, { seatNumber: cand, remapped: false });
      } else {
        const preferredSeat = anchorSeat + cIdx + 1;
        let assigned: number | null = null;
        if (preferredSeat >= 1 && preferredSeat <= safeCapacity && !occupied.has(preferredSeat)) {
          occupied.add(preferredSeat);
          assigned = preferredSeat;
        } else {
          assigned = takeNextBoundedSeat(1);
        }
        result.set(comp.memberId, {
          seatNumber: assigned,
          remapped: assigned !== cand,
        });
      }
    }

    return result;
  }

  private async getOtherOccupiedTableSeats(
    client: unknown,
    tableId: string | null,
    excludedInvitationIds: ReadonlyArray<string>,
    tableCapacity: number | null
  ): Promise<Set<number>> {
    const occupied = new Set<number>();
    if (!tableId) return occupied;

    const txSeating = client as {
      invitationCode?: {
        findMany?: (args: Record<string, unknown>) => Promise<InvitationCodeDTO[]>;
      };
      householdMember?: {
        findMany?: (args: Record<string, unknown>) => Promise<HouseholdMemberDTO[]>;
      };
    };

    if (typeof txSeating.invitationCode?.findMany !== 'function') {
      return occupied;
    }

    const includeMembers = typeof txSeating.householdMember?.findMany === 'function';
    const otherGuests = await txSeating.invitationCode.findMany({
      where: {
        tableId,
        id: { notIn: [...excludedInvitationIds] },
      },
      ...(includeMembers ? { include: { members: { orderBy: { displayOrder: 'asc' } } } } : {}),
    });

    if (!Array.isArray(otherGuests) || otherGuests.length === 0) {
      return occupied;
    }

    try {
      const { resolveDetailedSeatAssignments } = await import('@/features/seating');
      const detailed = resolveDetailedSeatAssignments(otherGuests, tableCapacity ?? 8);
      for (const seatNum of detailed.keys()) {
        occupied.add(seatNum);
      }
    } catch {
      for (const g of otherGuests) {
        if (typeof g.seatNumber === 'number' && g.seatNumber > 0) {
          occupied.add(g.seatNumber);
        }
        if (Array.isArray(g.members)) {
          for (const m of g.members) {
            if (typeof m.seatNumber === 'number' && m.seatNumber > 0) {
              occupied.add(m.seatNumber);
            }
          }
        }
      }
    }

    return occupied;
  }

  async previewMergeDuplicates(
    primaryId: string,
    secondaryIds: string[],
    options?: MergeDuplicatesOptions
  ): Promise<MergeInvitationCodesPreviewResult> {
    const { cleanPrimaryId, trimmedSecondaries } = this.parseAndValidateMergeIds(
      primaryId,
      secondaryIds
    );
    const allIds = [cleanPrimaryId, ...trimmedSecondaries];
    const secOrder = new Map(trimmedSecondaries.map((id, idx) => [id, idx]));

    const clientAny = this.repo.client as unknown as {
      invitationCode: {
        findMany: (args: Record<string, unknown>) => Promise<InvitationCodeDTO[]>;
      };
      householdMember?: {
        findMany?: (args: Record<string, unknown>) => Promise<HouseholdMemberDTO[]>;
      };
      subEventRsvp?: {
        findMany?: (args: Record<string, unknown>) => Promise<
          Array<{
            id: string;
            subEventId: string;
            invitationCodeId: string;
            status: 'attending' | 'declined' | 'pending';
            plusOneCount: number;
            dietaryNotes?: string | null;
            mealSelections?: unknown;
            subEvent?: { id: string; title: string; mealOptions?: unknown } | null;
            memberRsvps?: Array<{
              id: string;
              subEventRsvpId: string;
              householdMemberId: string;
              status: 'attending' | 'declined' | 'pending';
              mealOptionId?: string | null;
              dietaryNotes?: string | null;
            }>;
          }>
        >;
      };
      seatingTable?: {
        findMany?: (args?: Record<string, unknown>) => Promise<
          Array<{ id: string; name: string; capacity: number }>
        >;
      };
    };

    const foundRecords = await clientAny.invitationCode.findMany({
      where: { id: { in: allIds } },
    });
    const byId = new Map(foundRecords.map((r) => [r.id, r]));
    const primary = byId.get(cleanPrimaryId);
    if (!primary) {
      throw new Error('Validation Error: Primary guest record not found.');
    }
    const secondaries = trimmedSecondaries.map((secId) => {
      const rec = byId.get(secId);
      if (!rec) {
        throw new Error(`Validation Error: Secondary guest record "${secId}" not found.`);
      }
      return rec;
    });

    const merged = computeMergedInvitationPreview(primary, secondaries);
    const resolvedTableId =
      options && options.targetTableId !== undefined
        ? options.targetTableId
        : (merged.tableId ?? null);

    const allTables =
      typeof clientAny.seatingTable?.findMany === 'function'
        ? await clientAny.seatingTable.findMany({ orderBy: { name: 'asc' } })
        : [];
    const tableById = new Map(allTables.map((t) => [t.id, t]));
    const resolvedTable = resolvedTableId ? (tableById.get(resolvedTableId) ?? null) : null;

    const dbMembers =
      typeof clientAny.householdMember?.findMany === 'function'
        ? await clientAny.householdMember.findMany({
          where: { invitationCodeId: { in: allIds } },
          orderBy: { displayOrder: 'asc' },
        })
        : [];
    const dbMembersByInvite = new Map<string, HouseholdMemberDTO[]>();
    for (const m of dbMembers) {
      const invId = m.invitationCodeId || '';
      const list = dbMembersByInvite.get(invId) ?? [];
      list.push(m);
      dbMembersByInvite.set(invId, list);
    }

    const orderedInvites = [primary, ...secondaries];
    const allDerivedMembers: Array<{
      member: HouseholdMemberDTO;
      invite: InvitationCodeDTO;
      isFromPrimary: boolean;
    }> = [];
    for (const inv of orderedInvites) {
      const membersForInv = deriveHouseholdMembersFromInvitation({
        ...inv,
        members: dbMembersByInvite.get(inv.id),
      });
      for (const m of membersForInv) {
        allDerivedMembers.push({
          member: m,
          invite: inv,
          isFromPrimary: inv.id === cleanPrimaryId,
        });
      }
    }

    const allRsvps =
      typeof clientAny.subEventRsvp?.findMany === 'function'
        ? await clientAny.subEventRsvp.findMany({
          where: { invitationCodeId: { in: allIds } },
          include: {
            subEvent: true,
            memberRsvps: true,
          },
        })
        : [];

    const memberRsvpsByMemberId = new Map<string, MergePreviewMemberRsvpEntry[]>();
    for (const rsvp of allRsvps) {
      const subEventTitle = rsvp.subEvent?.title || 'Event';
      const mealOpts = normalizeMealOptions(rsvp.subEvent?.mealOptions);
      const mealMap = new Map(mealOpts.map((o) => [o.id, o.label]));
      const invMembers = allDerivedMembers
        .filter((entry) => entry.invite.id === rsvp.invitationCodeId)
        .map((entry) => entry.member);

      if (Array.isArray(rsvp.memberRsvps) && rsvp.memberRsvps.length > 0) {
        for (const mr of rsvp.memberRsvps) {
          const list = memberRsvpsByMemberId.get(mr.householdMemberId) ?? [];
          list.push({
            subEventId: rsvp.subEventId,
            subEventTitle,
            status: mr.status,
            mealOptionId: mr.mealOptionId ?? null,
            mealLabel: mr.mealOptionId ? (mealMap.get(mr.mealOptionId) ?? mr.mealOptionId) : null,
            dietaryNotes: mr.dietaryNotes ?? null,
            sourceMemberId: mr.householdMemberId,
          });
          memberRsvpsByMemberId.set(mr.householdMemberId, list);
        }
      } else if (rsvp.status !== 'pending') {
        const meals = normalizeMealSelections(rsvp.mealSelections);
        invMembers.forEach((m, idx) => {
          const isAttending = rsvp.status === 'attending' && idx <= (rsvp.plusOneCount ?? 0);
          const mealId = isAttending && meals[idx] ? meals[idx] : null;
          const list = memberRsvpsByMemberId.get(m.id) ?? [];
          list.push({
            subEventId: rsvp.subEventId,
            subEventTitle,
            status: isAttending ? 'attending' : 'declined',
            mealOptionId: mealId,
            mealLabel: mealId ? (mealMap.get(mealId) ?? mealId) : null,
            dietaryNotes: idx === 0 ? (rsvp.dietaryNotes ?? null) : null,
            sourceMemberId: m.id,
          });
          memberRsvpsByMemberId.set(m.id, list);
        });
      }
    }

    const resolutionMap = new Map<string, MergeMemberResolutionInput>(
      (options?.memberResolutions ?? []).map((r) => [r.sourceMemberId, r])
    );

    const primaryEntries = allDerivedMembers.filter((e) => e.isFromPrimary);
    const secondaryEntries = allDerivedMembers
      .filter((e) => !e.isFromPrimary)
      .sort(
        (a, b) =>
          (secOrder.get(a.invite.id) ?? 0) - (secOrder.get(b.invite.id) ?? 0) ||
          (a.member.displayOrder ?? 0) - (b.member.displayOrder ?? 0)
      );

    const keptCandidates: Array<{ id: string; fullName: string; role: string }> = [];

    const decisionByMemberId = new Map<
      string,
      {
        action: 'keep' | 'pair' | 'drop';
        targetMemberId: string | null;
        role: HouseholdMemberRole;
        explicitSeatNumber?: number | null;
        rsvpWinners?: Record<string, string>;
      }
    >();

    primaryEntries.forEach((pe, idx) => {
      const explicit = resolutionMap.get(pe.member.id);
      const action: 'keep' | 'drop' = idx === 0 ? 'keep' : explicit?.action === 'drop' ? 'drop' : 'keep';
      const role: HouseholdMemberRole =
        idx === 0
          ? 'PRIMARY'
          : explicit?.role && explicit.role !== 'PRIMARY'
            ? explicit.role
            : pe.member.role === 'PRIMARY'
              ? 'PARTNER'
              : pe.member.role;
      decisionByMemberId.set(pe.member.id, {
        action,
        targetMemberId: null,
        role,
        explicitSeatNumber: explicit?.seatNumber,
        rsvpWinners: explicit?.rsvpWinners,
      });
      if (action === 'keep') {
        keptCandidates.push({ id: pe.member.id, fullName: pe.member.fullName, role });
      }
    });

    const pairedSourcesByTarget = new Map<string, typeof secondaryEntries>();
    for (const se of secondaryEntries) {
      const explicit = resolutionMap.get(se.member.id);
      const matchedCandidate = keptCandidates.find((kc) =>
        areLikelySameHouseholdPerson(kc, se.member)
      );
      const defaultPairTarget = matchedCandidate?.id ?? null;
      const defaultRole: HouseholdMemberRole =
        se.member.role === 'PRIMARY' ? 'PARTNER' : se.member.role;

      let action: 'keep' | 'pair' | 'drop' = defaultPairTarget ? 'pair' : 'keep';
      let targetMemberId: string | null = defaultPairTarget;
      const role: HouseholdMemberRole = explicit?.role && explicit.role !== 'PRIMARY' ? explicit.role : defaultRole;

      if (explicit) {
        action = explicit.action;
        if (action === 'pair') {
          targetMemberId = explicit.targetMemberId ?? defaultPairTarget ?? primaryEntries[0]?.member.id ?? null;
        } else {
          targetMemberId = null;
        }
      }

      if (action === 'pair' && targetMemberId) {
        const list = pairedSourcesByTarget.get(targetMemberId) ?? [];
        list.push(se);
        pairedSourcesByTarget.set(targetMemberId, list);
      } else if (action === 'keep') {
        keptCandidates.push({ id: se.member.id, fullName: se.member.fullName, role });
      }

      decisionByMemberId.set(se.member.id, {
        action,
        targetMemberId,
        role,
        explicitSeatNumber: explicit?.seatNumber,
        rsvpWinners: explicit?.rsvpWinners,
      });
    }

    const survivingOrder = [
      ...primaryEntries.filter((pe) => decisionByMemberId.get(pe.member.id)?.action === 'keep'),
      ...secondaryEntries.filter((se) => decisionByMemberId.get(se.member.id)?.action === 'keep'),
    ];

    const chairInputs = survivingOrder.map((entry) => {
      const dec = decisionByMemberId.get(entry.member.id)!;
      if (dec.explicitSeatNumber !== undefined) {
        return {
          memberId: entry.member.id,
          candidateSeatNumber: dec.explicitSeatNumber,
          hadExplicitOverride: true,
        };
      }
      const pairedList = pairedSourcesByTarget.get(entry.member.id) ?? [];
      let candidateSeat: number | null =
        entry.invite.tableId === resolvedTableId ? (entry.member.seatNumber ?? null) : null;
      if (candidateSeat === null) {
        for (const paired of pairedList) {
          if (
            paired.invite.tableId === resolvedTableId &&
            typeof paired.member.seatNumber === 'number' &&
            paired.member.seatNumber > 0
          ) {
            candidateSeat = paired.member.seatNumber;
            break;
          }
        }
      }
      return {
        memberId: entry.member.id,
        candidateSeatNumber: candidateSeat,
        hadExplicitOverride: false,
      };
    });

    const otherOccupiedSeats = await this.getOtherOccupiedTableSeats(
      this.repo.client,
      resolvedTableId,
      allIds,
      resolvedTable?.capacity ?? null
    );
    const allocatedChairs = this.allocateMergedHouseholdChairs(
      chairInputs,
      resolvedTableId,
      resolvedTable?.capacity ?? null,
      otherOccupiedSeats
    );

    const rsvpConflicts: MergePreviewConflictItem[] = [];
    for (const [targetId, pairedList] of pairedSourcesByTarget.entries()) {
      const targetEntry = allDerivedMembers.find((e) => e.member.id === targetId);
      if (!targetEntry) continue;
      const targetRsvps = memberRsvpsByMemberId.get(targetId) ?? [];
      const targetRsvpByEvent = new Map(targetRsvps.map((r) => [r.subEventId, r]));

      for (const secEntry of pairedList) {
        const secRsvps = memberRsvpsByMemberId.get(secEntry.member.id) ?? [];
        for (const sr of secRsvps) {
          const pr = targetRsvpByEvent.get(sr.subEventId);
          if (!pr) continue;
          const statusDiffers =
            pr.status !== sr.status && pr.status !== 'pending' && sr.status !== 'pending';
          const mealDiffers =
            pr.status === 'attending' &&
            sr.status === 'attending' &&
            Boolean(pr.mealOptionId) &&
            Boolean(sr.mealOptionId) &&
            pr.mealOptionId !== sr.mealOptionId;
          if (statusDiffers || mealDiffers) {
            const defaultWinner =
              pr.status === 'attending'
                ? targetId
                : sr.status === 'attending'
                  ? secEntry.member.id
                  : targetId;
            rsvpConflicts.push({
              subEventId: sr.subEventId,
              subEventTitle: sr.subEventTitle,
              primaryMemberId: targetId,
              primaryMemberName: targetEntry.member.fullName,
              secondaryMemberId: secEntry.member.id,
              secondaryMemberName: secEntry.member.fullName,
              primaryStatus: pr.status,
              secondaryStatus: sr.status,
              primaryMealLabel: pr.mealLabel,
              secondaryMealLabel: sr.mealLabel,
              defaultWinnerMemberId: defaultWinner,
            });
          }
        }
      }
    }

    const previewMembers: MergePreviewMemberItem[] = allDerivedMembers.map((entry) => {
      const dec = decisionByMemberId.get(entry.member.id)!;
      const sourceTableId = entry.invite.tableId ?? null;
      const sourceTable = sourceTableId ? (tableById.get(sourceTableId) ?? null) : null;
      const sourceSeat = entry.member.seatNumber ?? null;
      const crossTableCleared = Boolean(
        dec.action === 'keep' &&
          sourceTableId &&
          sourceTableId !== resolvedTableId &&
          sourceSeat !== null
      );
      const chairInfo =
        dec.action === 'keep'
          ? allocatedChairs.get(entry.member.id)
          : dec.action === 'pair' && dec.targetMemberId
            ? allocatedChairs.get(dec.targetMemberId)
            : undefined;

      return {
        id: entry.member.id,
        invitationCodeId: entry.invite.id,
        invitationCode: entry.invite.code,
        isFromPrimary: entry.isFromPrimary,
        fullName: entry.member.fullName,
        firstName: entry.member.firstName ?? null,
        lastName: entry.member.lastName ?? null,
        role: entry.member.role,
        suggestedAction: dec.action,
        suggestedTargetMemberId: dec.targetMemberId,
        suggestedRole: dec.role,
        email: entry.member.email ?? null,
        phone: entry.member.phone ?? null,
        dietaryNotes: entry.member.dietaryNotes ?? null,
        sourceTableId,
        sourceTableName: sourceTable?.name ?? null,
        sourceSeatNumber: sourceSeat,
        resolvedSeatNumber: chairInfo?.seatNumber ?? null,
        seatRemapped: Boolean(chairInfo?.remapped),
        crossTableCleared,
        rsvps: memberRsvpsByMemberId.get(entry.member.id) ?? [],
      };
    });

    return {
      success: true,
      dryRun: true,
      primaryId: cleanPrimaryId,
      secondaryIds: trimmedSecondaries,
      resolvedTableId,
      resolvedTableName: resolvedTable?.name ?? null,
      resolvedTableCapacity: resolvedTable?.capacity ?? null,
      availableTables: allTables,
      members: previewMembers,
      rsvpConflicts,
    };
  }

  async mergeDuplicates(
    primaryId: string,
    secondaryIds: string[],
    authorOrOptions: string | (MergeDuplicatesOptions & { author?: string }) = 'Admin',
    maybeOptions?: MergeDuplicatesOptions
  ): Promise<MergeInvitationCodesResult> {
    const author =
      typeof authorOrOptions === 'string'
        ? authorOrOptions
        : (authorOrOptions?.author ?? 'Admin');
    const options =
      typeof authorOrOptions === 'object' && authorOrOptions !== null
        ? authorOrOptions
        : maybeOptions;
    const { cleanPrimaryId, trimmedSecondaries } = this.parseAndValidateMergeIds(
      primaryId,
      secondaryIds
    );

    return executeInTransaction(this.repo.client, async (tx: Prisma.TransactionClient) => {
      const allIds = [cleanPrimaryId, ...trimmedSecondaries];
      const foundRecords = await tx.invitationCode.findMany({
        where: { id: { in: allIds } },
      });

      const byId = new Map(foundRecords.map((rec) => [rec.id, rec]));
      const primary = byId.get(cleanPrimaryId);
      if (!primary) {
        throw new Error('Validation Error: Primary guest record not found.');
      }

      const secondaries = trimmedSecondaries.map((secId) => {
        const rec = byId.get(secId);
        if (!rec) {
          throw new Error(`Validation Error: Secondary guest record "${secId}" not found.`);
        }
        return rec;
      });

      const merged = computeMergedInvitationPreview(
        primary as unknown as InvitationCodeDTO,
        secondaries as unknown as InvitationCodeDTO[],
        {
          ...(options?.addressSourceId !== undefined
            ? { addressSourceId: options.addressSourceId }
            : {}),
          ...(options?.contactSourceId !== undefined
            ? { contactSourceId: options.contactSourceId }
            : {}),
        }
      );
      const resolvedTableId =
        options && options.targetTableId !== undefined
          ? options.targetTableId
          : (merged.tableId ?? null);
      const seatTransferred = !primary.tableId && Boolean(resolvedTableId);

      // 1. Transfer linked Contributor gift records
      const contributorResult = await tx.contributor.updateMany({
        where: { invitationCodeId: { in: trimmedSecondaries } },
        data: { invitationCodeId: cleanPrimaryId },
      });

      // 2. Transfer SubEventAccess records while avoiding @@unique([subEventId, invitationCodeId]) collisions
      const secOrder = new Map(trimmedSecondaries.map((id, idx) => [id, idx]));
      const allAccesses = await tx.subEventAccess.findMany({
        where: { invitationCodeId: { in: allIds } },
      });
      const coveredAccessSubEvents = new Set<string>(
        allAccesses
          .filter((a) => a.invitationCodeId === cleanPrimaryId)
          .map((a) => a.subEventId)
      );
      const accessIdsToTransfer: string[] = [];
      const accessIdsToDelete: string[] = [];
      const secondaryAccesses = allAccesses
        .filter((a) => a.invitationCodeId !== cleanPrimaryId)
        .sort(
          (a, b) => (secOrder.get(a.invitationCodeId) ?? 0) - (secOrder.get(b.invitationCodeId) ?? 0)
        );

      for (const acc of secondaryAccesses) {
        if (coveredAccessSubEvents.has(acc.subEventId)) {
          accessIdsToDelete.push(acc.id);
        } else {
          coveredAccessSubEvents.add(acc.subEventId);
          accessIdsToTransfer.push(acc.id);
        }
      }

      if (accessIdsToDelete.length > 0) {
        await tx.subEventAccess.deleteMany({
          where: { id: { in: accessIdsToDelete } },
        });
      }
      if (accessIdsToTransfer.length > 0) {
        await tx.subEventAccess.updateMany({
          where: { id: { in: accessIdsToTransfer } },
          data: { invitationCodeId: cleanPrimaryId },
        });
      }

      interface MergeMemberRecord {
        id: string;
        invitationCodeId: string;
        fullName: string;
        firstName?: string | null;
        lastName?: string | null;
        role: string;
        email?: string | null;
        phone?: string | null;
        dietaryNotes?: string | null;
        tags?: string[] | null;
        displayOrder?: number | null;
        seatNumber?: number | null;
      }
      interface MergeSubEventMemberRsvpRecord {
        id: string;
        subEventRsvpId: string;
        householdMemberId: string;
        status: 'attending' | 'declined' | 'pending';
        mealOptionId?: string | null;
        dietaryNotes?: string | null;
        isVirtual?: boolean;
      }
      const txAny = tx as unknown as {
        $queryRaw?: unknown;
        $executeRaw?: (query: Prisma.Sql) => Promise<number>;
        householdMember?: {
          findMany?: (args: Record<string, unknown>) => Promise<MergeMemberRecord[]>;
          create?: (args: { data: Record<string, unknown> }) => Promise<MergeMemberRecord>;
          createMany?: (args: { data: Array<Record<string, unknown>> }) => Promise<unknown>;
          update?: (args: Record<string, unknown>) => Promise<MergeMemberRecord>;
          deleteMany?: (args: Record<string, unknown>) => Promise<unknown>;
        };
        subEventMemberRsvp?: {
          findMany?: (args: Record<string, unknown>) => Promise<MergeSubEventMemberRsvpRecord[]>;
          create?: (args: { data: Record<string, unknown> }) => Promise<MergeSubEventMemberRsvpRecord>;
          createMany?: (args: { data: Array<Record<string, unknown>> }) => Promise<unknown>;
          update?: (args: Record<string, unknown>) => Promise<MergeSubEventMemberRsvpRecord>;
          deleteMany?: (args: Record<string, unknown>) => Promise<unknown>;
        };
        seatingTable?: {
          findUnique?: (args: { where: { id: string } }) => Promise<{
            id: string;
            name: string;
            capacity: number;
          } | null>;
        };
        subEvent?: {
          findMany?: unknown;
        };
      };

      const hasRelationalMembers = typeof txAny.householdMember?.findMany === 'function';

      // 3a. Materialize & reconcile HouseholdMember rows BEFORE touching SubEventRsvp deletions
      const survivingMembers: MergeMemberRecord[] = [];
      const pairedSourcesByTargetId = new Map<string, MergeMemberRecord[]>();
      const memberSourceInviteId = new Map<string, string>();
      const memberOriginalDisplayOrder = new Map<string, number>();
      const resolutionMap = new Map<string, MergeMemberResolutionInput>(
        (options?.memberResolutions ?? []).map((r) => [r.sourceMemberId, r])
      );
      const rsvpWinnersByTargetId = new Map<string, Record<string, string>>();
      let consolidatedCompanionCount = 0;
      let resolvedPrimarySeat: number | null = resolvedTableId ? (merged.seatNumber ?? null) : null;

      if (hasRelationalMembers) {
        let allMembers = await txAny.householdMember!.findMany!({
          where: { invitationCodeId: { in: allIds } },
          orderBy: { displayOrder: 'asc' },
        });

        // Materialize missing HouseholdMember rows for any legacy invitation before merging
        const canMaterializeCreateMany = typeof txAny.householdMember!.createMany === 'function';
        const canMaterializeCreate = typeof txAny.householdMember!.create === 'function';
        if (canMaterializeCreateMany || canMaterializeCreate) {
          const membersToMaterialize: Array<Record<string, unknown>> = [];
          for (const inv of [primary, ...secondaries]) {
            const existingForInv = allMembers.filter((m) => m.invitationCodeId === inv.id);
            const expectedMin = 1 + Math.max(0, inv.plusOneAllocations ?? 0);
            if (existingForInv.length < expectedMin) {
              const derived = deriveHouseholdMembersFromInvitation({
                ...(inv as unknown as InvitationCodeDTO),
                members: existingForInv.length > 0 ? (existingForInv as HouseholdMemberDTO[]) : undefined,
              });
              for (let idx = existingForInv.length; idx < derived.length; idx++) {
                const dm = derived[idx];
                membersToMaterialize.push({
                  invitationCodeId: inv.id,
                  fullName: dm.fullName,
                  firstName: dm.firstName ?? null,
                  lastName: dm.lastName ?? null,
                  role: dm.role,
                  email: dm.email ?? null,
                  phone: dm.phone ?? null,
                  dietaryNotes: dm.dietaryNotes ?? null,
                  tags: dm.tags ?? [],
                  displayOrder: idx,
                  seatNumber: dm.seatNumber ?? null,
                });
              }
            }
          }
          if (membersToMaterialize.length > 0) {
            if (canMaterializeCreateMany) {
              await txAny.householdMember!.createMany!({ data: membersToMaterialize });
              allMembers = await txAny.householdMember!.findMany!({
                where: { invitationCodeId: { in: allIds } },
                orderBy: { displayOrder: 'asc' },
              });
            } else if (canMaterializeCreate) {
              for (const createData of membersToMaterialize) {
                const created = await txAny.householdMember!.create!({ data: createData });
                allMembers.push(created);
              }
            }
          }
        }

        for (const m of allMembers) {
          memberSourceInviteId.set(m.id, m.invitationCodeId);
          memberOriginalDisplayOrder.set(m.id, m.displayOrder ?? 0);
        }

        const primaryMembers = allMembers
          .filter((m) => m.invitationCodeId === cleanPrimaryId)
          .sort((a, b) => {
            const aPrimary = a.role === 'PRIMARY' ? 0 : 1;
            const bPrimary = b.role === 'PRIMARY' ? 0 : 1;
            if (aPrimary !== bPrimary) return aPrimary - bPrimary;
            return (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
          });
        const secondaryMembers = allMembers
          .filter((m) => m.invitationCodeId !== cleanPrimaryId)
          .sort(
            (a, b) =>
              (secOrder.get(a.invitationCodeId) ?? 0) - (secOrder.get(b.invitationCodeId) ?? 0) ||
              (a.displayOrder ?? 0) - (b.displayOrder ?? 0)
          );

        const memberIdsToDelete: string[] = [];
        const memberUpdatesById = new Map<string, MergeHouseholdMemberPatch>();
        const queueMemberPatch = (id: string, patch: MergeHouseholdMemberPatch) => {
          const existingPatch = memberUpdatesById.get(id);
          if (existingPatch) {
            Object.assign(existingPatch, patch);
          } else {
            memberUpdatesById.set(id, { ...patch });
          }
        };
        const canUpdateMembers =
          typeof txAny.$executeRaw === 'function' ||
          typeof txAny.householdMember!.update === 'function';

        for (let idx = 0; idx < primaryMembers.length; idx++) {
          const pm = primaryMembers[idx];
          const explicit = resolutionMap.get(pm.id);
          if (idx > 0 && explicit?.action === 'drop') {
            memberIdsToDelete.push(pm.id);
            continue;
          }
          const nextRole: HouseholdMemberRole =
            idx === 0
              ? 'PRIMARY'
              : explicit?.role && explicit.role !== 'PRIMARY'
                ? explicit.role
                : pm.role === 'PRIMARY'
                  ? 'PARTNER'
                  : (pm.role as HouseholdMemberRole);
          if ((pm.role !== nextRole || pm.displayOrder !== survivingMembers.length) && canUpdateMembers) {
            queueMemberPatch(pm.id, { role: nextRole, displayOrder: survivingMembers.length });
            pm.role = nextRole;
            pm.displayOrder = survivingMembers.length;
          }
          if (explicit?.rsvpWinners) {
            rsvpWinnersByTargetId.set(pm.id, { ...explicit.rsvpWinners });
          }
          survivingMembers.push(pm);
        }

        for (const sm of secondaryMembers) {
          const explicit = resolutionMap.get(sm.id);
          const defaultMatchedTarget = survivingMembers.find((km) =>
            areLikelySameHouseholdPerson(km, sm)
          );
          const cleanedSecTags = stripAddressCollectionTag(sm.tags);

          let action: 'keep' | 'pair' | 'drop' = defaultMatchedTarget ? 'pair' : 'keep';
          let matchedTarget: MergeMemberRecord | undefined = defaultMatchedTarget;
          if (explicit) {
            action = explicit.action;
            if (action === 'pair') {
              matchedTarget =
                (explicit.targetMemberId
                  ? survivingMembers.find((m) => m.id === explicit.targetMemberId)
                  : undefined) ??
                defaultMatchedTarget ??
                survivingMembers[0];
            } else {
              matchedTarget = undefined;
            }
          }

          if (action === 'drop') {
            memberIdsToDelete.push(sm.id);
            continue;
          }

          if (action === 'pair' && matchedTarget && canUpdateMembers) {
            const mergedMemberTags = stripAddressCollectionTag(
              Array.from(
                new Set([
                  ...(Array.isArray(matchedTarget.tags) ? matchedTarget.tags : []),
                  ...cleanedSecTags,
                ])
              )
            );
            const mergedMemberDietary = mergeDietaryNotes([
              matchedTarget.dietaryNotes,
              sm.dietaryNotes,
            ]);
            const nextEmail = matchedTarget.email || sm.email || null;
            const nextPhone = matchedTarget.phone || sm.phone || null;

            const shouldPromotePlaceholder =
              isPlaceholderPlusOneName(matchedTarget.fullName) &&
              !isPlaceholderPlusOneName(sm.fullName);

            let nextFullName = matchedTarget.fullName;
            let nextFirstName = matchedTarget.firstName ?? null;
            let nextLastName = matchedTarget.lastName ?? null;
            let nextRole = matchedTarget.role as HouseholdMemberRole;

            if (shouldPromotePlaceholder) {
              nextFullName = sm.fullName.trim();
              const split = splitMemberFullName(nextFullName);
              nextFirstName = sm.firstName?.trim() || split.firstName || null;
              nextLastName = sm.lastName?.trim() || split.lastName || null;
              if (matchedTarget.role !== 'PRIMARY') {
                if (explicit?.role && explicit.role !== 'PRIMARY') {
                  nextRole = explicit.role;
                } else if (sm.role === 'PRIMARY') {
                  nextRole = 'PARTNER';
                } else if (sm.role !== 'PLUS_ONE') {
                  nextRole = sm.role as HouseholdMemberRole;
                }
              }
            }

            queueMemberPatch(matchedTarget.id, {
              ...(shouldPromotePlaceholder
                ? {
                  fullName: nextFullName,
                  firstName: nextFirstName,
                  lastName: nextLastName,
                  role: nextRole,
                }
                : {}),
              email: nextEmail,
              phone: nextPhone,
              dietaryNotes: mergedMemberDietary,
              tags: mergedMemberTags,
            });
            if (shouldPromotePlaceholder) {
              matchedTarget.fullName = nextFullName;
              matchedTarget.firstName = nextFirstName;
              matchedTarget.lastName = nextLastName;
              matchedTarget.role = nextRole;
            }
            matchedTarget.email = nextEmail;
            matchedTarget.phone = nextPhone;
            matchedTarget.dietaryNotes = mergedMemberDietary;
            matchedTarget.tags = mergedMemberTags;

            const pairedList = pairedSourcesByTargetId.get(matchedTarget.id) ?? [];
            pairedList.push(sm);
            pairedSourcesByTargetId.set(matchedTarget.id, pairedList);

            if (explicit?.rsvpWinners) {
              rsvpWinnersByTargetId.set(matchedTarget.id, {
                ...(rsvpWinnersByTargetId.get(matchedTarget.id) ?? {}),
                ...explicit.rsvpWinners,
              });
            }
          } else if (canUpdateMembers) {
            const defaultTransferredRole: HouseholdMemberRole =
              sm.role === 'PRIMARY' && survivingMembers.length > 0
                ? 'PARTNER'
                : (sm.role as HouseholdMemberRole);
            const transferredRole: HouseholdMemberRole =
              survivingMembers.length === 0
                ? 'PRIMARY'
                : explicit?.role && explicit.role !== 'PRIMARY'
                  ? explicit.role
                  : defaultTransferredRole;
            const nextOrder = survivingMembers.length;
            queueMemberPatch(sm.id, {
              invitationCodeId: cleanPrimaryId,
              role: transferredRole,
              tags: cleanedSecTags,
              displayOrder: nextOrder,
            });
            const updatedSm: MergeMemberRecord = {
              ...sm,
              invitationCodeId: cleanPrimaryId,
              role: transferredRole,
              tags: cleanedSecTags,
              displayOrder: nextOrder,
            };
            survivingMembers.push(updatedSm);
            if (explicit?.rsvpWinners) {
              rsvpWinnersByTargetId.set(updatedSm.id, { ...explicit.rsvpWinners });
            }
          }
        }

        // Compute chair seat allocation and primary email override into the same member update batch
        if (survivingMembers.length > 0) {
          const targetTable =
            resolvedTableId && typeof txAny.seatingTable?.findUnique === 'function'
              ? await txAny.seatingTable.findUnique({ where: { id: resolvedTableId } })
              : null;
          const otherOccupiedSeats = await this.getOtherOccupiedTableSeats(
            tx,
            resolvedTableId,
            allIds,
            targetTable?.capacity ?? null
          );

          const chairInputs = survivingMembers.map((sm) => {
            const explicit = resolutionMap.get(sm.id);
            if (explicit?.seatNumber !== undefined) {
              return {
                memberId: sm.id,
                candidateSeatNumber: explicit.seatNumber,
                hadExplicitOverride: true,
              };
            }
            const origInviteId = memberSourceInviteId.get(sm.id) ?? sm.invitationCodeId;
            const origInvite = byId.get(origInviteId);
            let candidateSeat: number | null =
              origInvite && origInvite.tableId === resolvedTableId ? (sm.seatNumber ?? null) : null;

            if (candidateSeat === null) {
              const pairedSources = pairedSourcesByTargetId.get(sm.id) ?? [];
              for (const ps of pairedSources) {
                const psInviteId = memberSourceInviteId.get(ps.id) ?? ps.invitationCodeId;
                const psInvite = byId.get(psInviteId);
                if (
                  psInvite &&
                  psInvite.tableId === resolvedTableId &&
                  typeof ps.seatNumber === 'number' &&
                  ps.seatNumber > 0
                ) {
                  candidateSeat = ps.seatNumber;
                  break;
                }
              }
            }

            return {
              memberId: sm.id,
              candidateSeatNumber: candidateSeat,
              hadExplicitOverride: false,
            };
          });

          const allocatedChairs = this.allocateMergedHouseholdChairs(
            chairInputs,
            resolvedTableId,
            targetTable?.capacity ?? null,
            otherOccupiedSeats
          );

          if (canUpdateMembers) {
            for (const sm of survivingMembers) {
              const nextSeat = allocatedChairs.get(sm.id)?.seatNumber ?? null;
              if ((sm.seatNumber ?? null) !== nextSeat) {
                queueMemberPatch(sm.id, { seatNumber: nextSeat });
                sm.seatNumber = nextSeat;
              }
            }
          }

          resolvedPrimarySeat = allocatedChairs.get(survivingMembers[0].id)?.seatNumber ?? null;

          if (
            options?.contactSourceId !== undefined &&
            canUpdateMembers &&
            (survivingMembers[0].email ?? null) !== (merged.email ?? null)
          ) {
            queueMemberPatch(survivingMembers[0].id, { email: merged.email ?? null });
            survivingMembers[0].email = merged.email ?? null;
          }
        }

        await flushMergeHouseholdMemberUpdatesInTx(txAny, memberUpdatesById);

        if (
          memberIdsToDelete.length > 0 &&
          typeof txAny.householdMember!.deleteMany === 'function'
        ) {
          await txAny.householdMember!.deleteMany({
            where: { id: { in: memberIdsToDelete } },
          });
        }

        consolidatedCompanionCount = Math.max(0, survivingMembers.length - 1);
      }

      // 3b. Transfer SubEventRsvp & repoint SubEventMemberRsvp BEFORE deleting secondary SubEventRsvp rows
      const allRsvps = await tx.subEventRsvp.findMany({
        where: { invitationCodeId: { in: allIds } },
      });
      const rsvpsBySubEvent = new Map<string, typeof allRsvps>();
      for (const rsvp of allRsvps) {
        const list = rsvpsBySubEvent.get(rsvp.subEventId);
        if (list) list.push(rsvp);
        else rsvpsBySubEvent.set(rsvp.subEventId, [rsvp]);
      }

      const allMemberRsvps: MergeSubEventMemberRsvpRecord[] =
        hasRelationalMembers &&
        allRsvps.length > 0 &&
        typeof txAny.subEventMemberRsvp?.findMany === 'function'
          ? await txAny.subEventMemberRsvp.findMany({
            where: { subEventRsvpId: { in: allRsvps.map((r) => r.id) } },
          })
          : [];

      const memberRsvpsByRsvpId = new Map<string, MergeSubEventMemberRsvpRecord[]>();
      for (const mr of allMemberRsvps) {
        const list = memberRsvpsByRsvpId.get(mr.subEventRsvpId) ?? [];
        list.push(mr);
        memberRsvpsByRsvpId.set(mr.subEventRsvpId, list);
      }

      let transferredRsvpCount = 0;
      const rsvpIdsToDelete: string[] = [];
      const memberRsvpIdsToDelete: string[] = [];
      const memberRsvpUpdates: MergeSubEventMemberRsvpUpdateRow[] = [];
      const memberRsvpCreates: Array<Record<string, unknown>> = [];
      const subEventRsvpUpdates: MergeSubEventRsvpUpdateRow[] = [];

      const canUpdateMemberRsvp =
        typeof txAny.$executeRaw === 'function' ||
        typeof txAny.subEventMemberRsvp?.update === 'function';
      const canCreateMemberRsvp =
        typeof txAny.subEventMemberRsvp?.createMany === 'function' ||
        typeof txAny.subEventMemberRsvp?.create === 'function';

      for (const [subEventId, group] of rsvpsBySubEvent.entries()) {
        const primaryRsvp = group.find((r) => r.invitationCodeId === cleanPrimaryId);
        const secRsvps = group
          .filter((r) => r.invitationCodeId !== cleanPrimaryId)
          .sort(
            (a, b) => (secOrder.get(a.invitationCodeId) ?? 0) - (secOrder.get(b.invitationCodeId) ?? 0)
          );

        if (secRsvps.length === 0 && !hasRelationalMembers) continue;

        const orderedCandidates = [...(primaryRsvp ? [primaryRsvp] : []), ...secRsvps];
        const prioritizedRsvps = [
          ...orderedCandidates.filter((r) => r.status === 'attending'),
          ...orderedCandidates.filter((r) => r.status !== 'attending' && r.status !== 'declined'),
        ];

        const combinedRsvpDietary =
          mergeDietaryNotes([
            primaryRsvp?.dietaryNotes,
            ...secRsvps.map((r) => r.dietaryNotes),
          ]) ?? '';

        const resolvedAnswers: Record<string, string> = {};
        for (const candidate of prioritizedRsvps) {
          const candidateAnswers = normalizeCustomAnswers(candidate.customAnswers);
          for (const [qId, ans] of Object.entries(candidateAnswers)) {
            if (!resolvedAnswers[qId]) {
              resolvedAnswers[qId] = ans;
            }
          }
        }

        if (hasRelationalMembers && survivingMembers.length > 0 && typeof txAny.subEventMemberRsvp?.findMany === 'function') {
          if (secRsvps.length === 0 && !primaryRsvp) continue;

          // Ensure a surviving parent SubEventRsvp row exists on cleanPrimaryId BEFORE repointing SubEventMemberRsvp
          let targetRsvpId: string;
          let repointedSecAsTarget = false;
          if (primaryRsvp) {
            targetRsvpId = primaryRsvp.id;
            for (const sr of secRsvps) {
              rsvpIdsToDelete.push(sr.id);
            }
          } else {
            const chosenSec = secRsvps.find((r) => r.status !== 'pending') ?? secRsvps[0];
            targetRsvpId = chosenSec.id;
            repointedSecAsTarget = true;
            transferredRsvpCount++;
            for (const sr of secRsvps) {
              if (sr.id !== chosenSec.id) {
                rsvpIdsToDelete.push(sr.id);
              }
            }
          }

          // Build lookup of candidate SubEventMemberRsvp rows by householdMemberId for this subEvent
          const candidateByMemberId = new Map<string, MergeSubEventMemberRsvpRecord>();
          for (const rsvpRow of orderedCandidates) {
            const dbMrList = memberRsvpsByRsvpId.get(rsvpRow.id) ?? [];
            if (dbMrList.length > 0) {
              for (const mr of dbMrList) {
                candidateByMemberId.set(mr.householdMemberId, mr);
              }
            } else if (rsvpRow.status !== 'pending') {
              // Synthesize per-member entries from legacy scalar RSVP if relational rows were absent
              const rMeals = normalizeMealSelections(rsvpRow.mealSelections);
              const sourceMembers = [
                ...survivingMembers.filter(
                  (sm) => memberSourceInviteId.get(sm.id) === rsvpRow.invitationCodeId
                ),
                ...Array.from(pairedSourcesByTargetId.values())
                  .flat()
                  .filter((pm) => memberSourceInviteId.get(pm.id) === rsvpRow.invitationCodeId),
              ].sort(
                (a, b) =>
                  (memberOriginalDisplayOrder.get(a.id) ?? 0) -
                  (memberOriginalDisplayOrder.get(b.id) ?? 0)
              );

              sourceMembers.forEach((m, idx) => {
                const isAttending =
                  rsvpRow.status === 'attending' && idx <= (rsvpRow.plusOneCount ?? 0);
                candidateByMemberId.set(m.id, {
                  id: `virtual-${rsvpRow.id}-${m.id}`,
                  subEventRsvpId: rsvpRow.id,
                  householdMemberId: m.id,
                  status: isAttending ? 'attending' : 'declined',
                  mealOptionId: isAttending && rMeals[idx] ? rMeals[idx] : null,
                  dietaryNotes: idx === 0 ? (rsvpRow.dietaryNotes ?? null) : null,
                  isVirtual: true,
                });
              });
            }
          }

          const finalMemberStatuses: Array<{
            member: MergeMemberRecord;
            status: 'attending' | 'declined' | 'pending';
            mealOptionId: string | null;
            dietaryNotes: string | null;
          }> = [];

          for (const survMember of survivingMembers) {
            const pairedSources = pairedSourcesByTargetId.get(survMember.id) ?? [];
            const candidatePool = [survMember.id, ...pairedSources.map((ps) => ps.id)]
              .map((mid) => candidateByMemberId.get(mid))
              .filter((c): c is MergeSubEventMemberRsvpRecord => Boolean(c));

            if (candidatePool.length === 0) {
              finalMemberStatuses.push({
                member: survMember,
                status: 'pending',
                mealOptionId: null,
                dietaryNotes: null,
              });
              continue;
            }

            const explicitWinnerMemberId =
              rsvpWinnersByTargetId.get(survMember.id)?.[subEventId] ??
              rsvpWinnersByTargetId.get(survMember.id)?.['*'] ??
              null;
            let winner = explicitWinnerMemberId
              ? candidatePool.find((c) => c.householdMemberId === explicitWinnerMemberId)
              : undefined;

            if (!winner) {
              winner =
                candidatePool.find((c) => c.status === 'attending' && Boolean(c.mealOptionId)) ??
                candidatePool.find((c) => c.status === 'attending') ??
                candidatePool.find((c) => c.status !== 'pending') ??
                candidatePool[0];
            }

            const mergedMrDietary = mergeDietaryNotes(candidatePool.map((c) => c.dietaryNotes));
            const nextStatus = winner.status;
            const nextMeal = nextStatus === 'attending' ? (winner.mealOptionId ?? null) : null;

            const existingOnTarget = candidatePool.find(
              (c) =>
                !c.isVirtual &&
                c.subEventRsvpId === targetRsvpId &&
                c.householdMemberId === survMember.id
            );
            const reusableDbRow =
              existingOnTarget ?? candidatePool.find((c) => !c.isVirtual);

            if (existingOnTarget && canUpdateMemberRsvp) {
              memberRsvpUpdates.push({
                id: existingOnTarget.id,
                status: nextStatus,
                mealOptionId: nextMeal,
                dietaryNotes: mergedMrDietary,
              });
              // Delete any other duplicate DB rows on targetRsvpId if they pointed to paired members
              for (const c of candidatePool) {
                if (!c.isVirtual && c.id !== existingOnTarget.id && c.subEventRsvpId === targetRsvpId) {
                  memberRsvpIdsToDelete.push(c.id);
                }
              }
            } else if (reusableDbRow && canUpdateMemberRsvp) {
              memberRsvpUpdates.push({
                id: reusableDbRow.id,
                subEventRsvpId: targetRsvpId,
                householdMemberId: survMember.id,
                status: nextStatus,
                mealOptionId: nextMeal,
                dietaryNotes: mergedMrDietary,
              });
            } else if (canCreateMemberRsvp) {
              memberRsvpCreates.push({
                subEventRsvpId: targetRsvpId,
                householdMemberId: survMember.id,
                status: nextStatus,
                mealOptionId: nextMeal,
                dietaryNotes: mergedMrDietary,
              });
            }

            finalMemberStatuses.push({
              member: survMember,
              status: nextStatus,
              mealOptionId: nextMeal,
              dietaryNotes: mergedMrDietary,
            });
          }

          const attendingEntries = finalMemberStatuses.filter((e) => e.status === 'attending');
          const hasDeclinedEntry = finalMemberStatuses.some((e) => e.status === 'declined');
          const resolvedStatus: 'attending' | 'declined' | 'pending' =
            attendingEntries.length > 0
              ? 'attending'
              : hasDeclinedEntry
                ? 'declined'
                : 'pending';
          const resolvedPlusOneCount =
            attendingEntries.length > 0 ? Math.max(0, attendingEntries.length - 1) : 0;
          const resolvedMeals = attendingEntries
            .map((e) => e.mealOptionId || '')
            .filter(Boolean);
          const resolvedPlusOneNames = attendingEntries
            .filter((e) => e.member.role !== 'PRIMARY' && !isPlaceholderPlusOneName(e.member.fullName))
            .map((e) => e.member.fullName);
          const combinedMemberDietary =
            mergeDietaryNotes([
              combinedRsvpDietary,
              ...finalMemberStatuses.map((e) => e.dietaryNotes),
            ]) ?? '';

          subEventRsvpUpdates.push({
            id: targetRsvpId,
            ...(repointedSecAsTarget ? { invitationCodeId: cleanPrimaryId } : {}),
            status: resolvedStatus,
            plusOneCount: resolvedPlusOneCount,
            dietaryNotes: combinedMemberDietary,
            mealSelections: resolvedMeals,
            customAnswers: resolvedStatus === 'declined' ? {} : resolvedAnswers,
            plusOneNames: resolvedPlusOneNames,
          });
          if (!repointedSecAsTarget && secRsvps.length > 0) {
            transferredRsvpCount++;
          }
          continue;
        }

        // Legacy / mock fallback when HouseholdMember delegate is unavailable
        if (secRsvps.length === 0) continue;

        const maxRsvpPlusOnes = Math.max(
          primaryRsvp?.plusOneCount ?? 0,
          ...secRsvps.map((r) => r.plusOneCount ?? 0)
        );

        const resolvedStatus = primaryRsvp
          ? primaryRsvp.status !== 'pending'
            ? primaryRsvp.status
            : secRsvps.find((r) => r.status !== 'pending')?.status ?? primaryRsvp.status
          : (secRsvps.find((r) => r.status !== 'pending') ?? secRsvps[0]).status;

        const resolvedPlusOneCount = resolvedStatus === 'declined' ? 0 : maxRsvpPlusOnes;

        let resolvedMeals: string[] = [];
        let resolvedPlusOneNames: string[] = [];

        if (resolvedStatus !== 'declined') {
          for (const candidate of prioritizedRsvps) {
            const candidateMeals = normalizeMealSelections(candidate.mealSelections);
            if (resolvedMeals.length === 0 && candidateMeals.some(Boolean)) {
              resolvedMeals = candidateMeals;
            }
            const candidateNames = normalizePlusOneNames(candidate.plusOneNames);
            if (resolvedPlusOneNames.length === 0 && candidateNames.some(Boolean)) {
              resolvedPlusOneNames = candidateNames.slice(0, resolvedPlusOneCount);
            }
          }
        }

        const hasJsonbRsvpFields = orderedCandidates.some(
          (r) =>
            r.mealSelections !== undefined ||
            r.customAnswers !== undefined ||
            r.plusOneNames !== undefined
        );

        if (primaryRsvp) {
          const prevMeals = normalizeMealSelections(primaryRsvp.mealSelections);
          const prevAnswers = normalizeCustomAnswers(primaryRsvp.customAnswers);
          const prevNames = normalizePlusOneNames(primaryRsvp.plusOneNames);
          const jsonbChanged =
            hasJsonbRsvpFields &&
            (JSON.stringify(resolvedMeals) !== JSON.stringify(prevMeals) ||
              JSON.stringify(resolvedAnswers) !== JSON.stringify(prevAnswers) ||
              JSON.stringify(resolvedPlusOneNames) !== JSON.stringify(prevNames));

          if (
            resolvedStatus !== primaryRsvp.status ||
            resolvedPlusOneCount !== primaryRsvp.plusOneCount ||
            combinedRsvpDietary !== (primaryRsvp.dietaryNotes ?? '') ||
            jsonbChanged
          ) {
            subEventRsvpUpdates.push({
              id: primaryRsvp.id,
              status: resolvedStatus,
              plusOneCount: resolvedPlusOneCount,
              dietaryNotes: combinedRsvpDietary,
              ...(hasJsonbRsvpFields
                ? {
                  mealSelections: resolvedMeals,
                  customAnswers: resolvedAnswers,
                  plusOneNames: resolvedPlusOneNames,
                }
                : {}),
            });
            transferredRsvpCount++;
          }
          for (const sr of secRsvps) {
            rsvpIdsToDelete.push(sr.id);
          }
        } else {
          const chosenSec = secRsvps.find((r) => r.status !== 'pending') ?? secRsvps[0];
          subEventRsvpUpdates.push({
            id: chosenSec.id,
            invitationCodeId: cleanPrimaryId,
            plusOneCount: resolvedPlusOneCount,
            dietaryNotes: combinedRsvpDietary,
            ...(hasJsonbRsvpFields
              ? {
                mealSelections: resolvedMeals,
                customAnswers: resolvedAnswers,
                plusOneNames: resolvedPlusOneNames,
              }
              : {}),
          });
          transferredRsvpCount++;
          for (const sr of secRsvps) {
            if (sr.id !== chosenSec.id) {
              rsvpIdsToDelete.push(sr.id);
            }
          }
        }
      }

      if (
        memberRsvpIdsToDelete.length > 0 &&
        typeof txAny.subEventMemberRsvp?.deleteMany === 'function'
      ) {
        await txAny.subEventMemberRsvp.deleteMany({
          where: { id: { in: memberRsvpIdsToDelete } },
        });
      }

      await flushSubEventMemberRsvpUpdatesInTx(txAny, memberRsvpUpdates);

      if (memberRsvpCreates.length > 0) {
        if (typeof txAny.subEventMemberRsvp?.createMany === 'function') {
          await txAny.subEventMemberRsvp.createMany({ data: memberRsvpCreates });
        } else if (typeof txAny.subEventMemberRsvp?.create === 'function') {
          for (const createData of memberRsvpCreates) {
            await txAny.subEventMemberRsvp.create({ data: createData });
          }
        }
      }

      await flushSubEventRsvpUpdatesInTx(
        tx as unknown as {
          $executeRaw?: (query: Prisma.Sql) => Promise<number>;
          subEventRsvp?: {
            update?: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<unknown>;
          };
        },
        subEventRsvpUpdates
      );

      if (rsvpIdsToDelete.length > 0) {
        await tx.subEventRsvp.deleteMany({
          where: { id: { in: rsvpIdsToDelete } },
        });
      }

      // 4. Transfer BroadcastRecipient delivery logs & rewrite scheduled BroadcastMessage selectedIds
      const broadcastResult = await tx.broadcastRecipient.updateMany({
        where: { invitationCodeId: { in: trimmedSecondaries } },
        data: { invitationCodeId: cleanPrimaryId },
      });

      if (typeof tx.broadcastMessage?.findMany === 'function') {
        const scheduledBroadcasts = await tx.broadcastMessage.findMany({
          where: { status: { in: ['PENDING', 'SCHEDULED'] } },
          select: { id: true, targetFilters: true },
        });
        const secondaryIdSet = new Set(trimmedSecondaries);
        const broadcastTargetFilterUpdates: Array<{
          id: string;
          targetFilters: Record<string, unknown>;
        }> = [];
        for (const bm of scheduledBroadcasts) {
          const tf = bm.targetFilters;
          if (tf && typeof tf === 'object' && !Array.isArray(tf)) {
            const tfRecord = tf as Record<string, unknown>;
            if (Array.isArray(tfRecord.selectedIds)) {
              let changed = false;
              const rewrittenIds: string[] = [];
              for (const rawId of tfRecord.selectedIds) {
                if (typeof rawId !== 'string') continue;
                const mappedId = secondaryIdSet.has(rawId) ? cleanPrimaryId : rawId;
                if (mappedId !== rawId) changed = true;
                if (!rewrittenIds.includes(mappedId)) {
                  rewrittenIds.push(mappedId);
                }
              }
              if (changed) {
                broadcastTargetFilterUpdates.push({
                  id: bm.id,
                  targetFilters: {
                    ...tfRecord,
                    selectedIds: rewrittenIds,
                  },
                });
              }
            }
          }
        }
        await flushBroadcastMessageTargetFiltersInTx(
          tx as unknown as {
            $executeRaw?: (query: Prisma.Sql) => Promise<number>;
            broadcastMessage?: {
              update?: (args: {
                where: { id: string };
                data: { targetFilters: Prisma.InputJsonValue };
              }) => Promise<unknown>;
            };
          },
          broadcastTargetFilterUpdates
        );
      }

      // 5. Delete secondary InvitationCode records before consolidating seating & scalars onto primary
      await tx.invitationCode.deleteMany({
        where: { id: { in: trimmedSecondaries } },
      });

      // 6 & 7. Consolidate profile, seating, and canonical scalar projections onto primary InvitationCode
      const projectedFromSurviving = hasRelationalMembers
        ? computeScalarProjectionFromMembers(survivingMembers as unknown as HouseholdMemberDTO[])
        : null;
      const resolvedMergedPlusOnes = projectedFromSurviving
        ? projectedFromSurviving.plusOneAllocations
        : Math.max(merged.plusOneAllocations ?? 0, consolidatedCompanionCount);

      const resolvedEmail =
        options?.contactSourceId !== undefined
          ? merged.email
          : (projectedFromSurviving?.email ?? merged.email);

      const prunedExtraFields =
        hasRelationalMembers && merged.extraFields
          ? pruneRsvpDraftForMembers(
            merged.extraFields,
            new Set(survivingMembers.map((m) => m.id))
          )
          : merged.extraFields;

      const resolvedMergedGuestName = projectedFromSurviving?.guestName ?? merged.guestName;
      const resolvedMergedPlusOneFirstName = projectedFromSurviving
        ? projectedFromSurviving.plusOneFirstName
        : merged.plusOneFirstName;
      const resolvedMergedPlusOneLastName = projectedFromSurviving
        ? projectedFromSurviving.plusOneLastName
        : merged.plusOneLastName;

      let updatedPrimary = await tx.invitationCode.update({
        where: { id: cleanPrimaryId },
        data: {
          guestName: resolvedMergedGuestName,
          email: resolvedEmail,
          addressLine1: merged.addressLine1,
          addressLine2: merged.addressLine2,
          city: merged.city,
          state: merged.state,
          zipCode: merged.zipCode,
          country: merged.country,
          dietaryNotes: mergeDietaryNotes([
            merged.dietaryNotes,
            projectedFromSurviving?.dietaryNotes,
          ]),
          plusOneAllocations: resolvedMergedPlusOnes,
          plusOneFirstName: resolvedMergedPlusOneFirstName,
          plusOneLastName: resolvedMergedPlusOneLastName,
          householdName: merged.householdName,
          partyGroup: merged.partyGroup,
          partyTags: merged.partyTags,
          searchNameKeys: computeGuestSearchNameKeys({
            guestName: resolvedMergedGuestName,
            plusOneFirstName: resolvedMergedPlusOneFirstName,
            plusOneLastName: resolvedMergedPlusOneLastName,
            members: hasRelationalMembers ? survivingMembers : null,
          }),
          extraFields:
            prunedExtraFields === null
              ? Prisma.DbNull
              : (prunedExtraFields as Prisma.InputJsonValue),
          used: merged.used,
          usedAt: merged.usedAt ? new Date(merged.usedAt) : null,
          tableId: resolvedTableId,
          seatNumber: resolvedPrimarySeat,
          ...(projectedFromSurviving
            ? { plusOneSeatNumbers: projectedFromSurviving.plusOneSeatNumbers }
            : {}),
        },
      });

      // 8. Resync InvitationCode RSVP projections (extraFields.mealSummary, plusOneCount, etc.)
      if (
        hasRelationalMembers &&
        allRsvps.length > 0 &&
        (typeof txAny.$queryRaw === 'function' || typeof txAny.subEvent?.findMany === 'function')
      ) {
        const { SubEventService } = await import('@/features/sub-events');
        const subEventService = new SubEventService(tx);
        await subEventService.resyncInvitationCodesByIds([cleanPrimaryId], author);
        if (typeof tx.invitationCode?.findUnique === 'function') {
          const reloaded = await tx.invitationCode.findUnique({
            where: { id: cleanPrimaryId },
            include: { members: { orderBy: { displayOrder: 'asc' } } },
          });
          if (reloaded) {
            updatedPrimary = reloaded;
          }
        }
      } else if (hasRelationalMembers && typeof txAny.householdMember?.findMany === 'function') {
        const membersAfter = await txAny.householdMember.findMany({
          where: { invitationCodeId: cleanPrimaryId },
          orderBy: { displayOrder: 'asc' },
        });
        (updatedPrimary as unknown as InvitationCodeDTO).members =
          membersAfter as unknown as HouseholdMemberDTO[];
      }

      const transferredCounts = {
        contributors: contributorResult.count,
        subEventAccesses: accessIdsToTransfer.length,
        subEventRsvps: transferredRsvpCount,
        broadcastRecipients: broadcastResult.count,
        seatTransferred,
      };

      await createAuditSnapshot(
        'InvitationCode',
        'merge_duplicates',
        {
          primaryId: cleanPrimaryId,
          primaryCode: primary.code,
          mergedSecondaryIds: trimmedSecondaries,
          mergedSecondaryCodes: secondaries.map((s) => s.code),
          transferredCounts,
          record: updatedPrimary,
        },
        author,
        tx
      );

      return {
        success: true,
        record: updatedPrimary as unknown as InvitationCodeDTO,
        mergedCount: trimmedSecondaries.length,
        transferredCounts,
      };
    });
  }
}
