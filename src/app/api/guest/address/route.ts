import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { parseJsonRequestBody } from '@/utils/contentType';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { prisma } from '@/lib/prisma';
import type { Prisma } from '@prisma/client';
import {
  getHydratedGuestInvitation,
  updateHydratedGuestInvitation,
} from '@/lib/requestContext';
import {
  GuestAddressUpdateSchema,
  deriveHouseholdMembersFromInvitation,
  isPlaceholderPlusOneName,
  type HouseholdMemberDTO,
} from '@/features/registry';
import {
  GUEST_NAME_MAX_LENGTH,
  mergeDietaryNotes,
  splitMemberFullName,
} from '@/utils/invitationValidation';

interface HouseholdMemberDelegate {
  findMany?: (args: {
    where: { invitationCodeId: string };
    orderBy: { displayOrder: 'asc' };
  }) => Promise<HouseholdMemberDTO[]>;
  update?: (args: {
    where: { id: string };
    data: Record<string, unknown>;
  }) => Promise<HouseholdMemberDTO>;
  create?: (args: {
    data: Record<string, unknown>;
  }) => Promise<HouseholdMemberDTO>;
}

function getHouseholdMemberDelegate(): HouseholdMemberDelegate | undefined {
  const candidate = (prisma as unknown as { householdMember?: HouseholdMemberDelegate })
    ?.householdMember;
  return candidate && typeof candidate.findMany === 'function' ? candidate : undefined;
}

function parseExtraObject(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? { ...(parsed as Record<string, unknown>) }
        : {};
    } catch {
      return {};
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
  }
  return {};
}

export const GET = withApiMiddleware(async (req: NextRequest) => {
  const session = await getGuestInviteSession(req);
  if (!session) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized. Please enter your invitation code.' },
      { status: 401 }
    );
  }

  const record =
    getHydratedGuestInvitation(session.code, req) ??
    (await prisma.invitationCode.findUnique({
      where: { code: session.code.toUpperCase(), isSample: false },
    }));

  if (!record || record.isSample) {
    return NextResponse.json(
      { success: false, error: 'Invitation code not found.' },
      { status: 404 }
    );
  }

  const memberDelegate = getHouseholdMemberDelegate();
  const includeRoster =
    req.nextUrl?.searchParams?.get('includeRoster') === '1' ||
    req.nextUrl?.searchParams?.get('includeRoster') === 'true';

  let membersPayload: HouseholdMemberDTO[] | undefined;
  if (includeRoster || memberDelegate) {
    const dbMembers =
      memberDelegate && record.id
        ? await memberDelegate.findMany!({
          where: { invitationCodeId: record.id },
          orderBy: { displayOrder: 'asc' },
        })
        : undefined;
    if (includeRoster || Array.isArray(dbMembers)) {
      membersPayload = deriveHouseholdMembersFromInvitation({
        ...record,
        members: Array.isArray(dbMembers) && dbMembers.length > 0 ? dbMembers : undefined,
      });
    }
  }

  return NextResponse.json({
    success: true,
    data: {
      guestName: record.guestName,
      code: record.code,
      addressLine1: record.addressLine1 || '',
      addressLine2: record.addressLine2 || '',
      city: record.city || '',
      state: record.state || '',
      zipCode: record.zipCode || '',
      country: record.country || '',
      ...(membersPayload !== undefined
        ? {
          householdName: record.householdName || '',
          plusOneAllocations: Math.max(0, record.plusOneAllocations ?? 0),
          members: membersPayload,
        }
        : {}),
    },
  });
});

export const PUT = withApiMiddleware(async (req: NextRequest) => {
  const session = await getGuestInviteSession(req);
  if (!session) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized. Please enter your invitation code.' },
      { status: 401 }
    );
  }

  const body = await parseJsonRequestBody(req);
  const parseResult = GuestAddressUpdateSchema.safeParse(body);

  if (!parseResult.success) {
    return NextResponse.json(
      { success: false, error: parseResult.error.issues[0]?.message || 'Invalid address input.' },
      { status: 400 }
    );
  }

  const existing =
    getHydratedGuestInvitation(session.code, req) ??
    (await prisma.invitationCode.findUnique({
      where: { code: session.code.toUpperCase(), isSample: false },
    }));

  if (!existing || existing.isSample) {
    return NextResponse.json(
      { success: false, error: 'Invitation code not found.' },
      { status: 404 }
    );
  }

  const {
    addressLine1,
    addressLine2,
    city,
    state,
    zipCode,
    country,
    householdName,
    members: submittedMembers,
  } = parseResult.data;

  const isRosterUpdate = submittedMembers !== undefined || householdName !== undefined;
  const memberDelegate = getHouseholdMemberDelegate();

  const updateData: Prisma.InvitationCodeUpdateInput = isRosterUpdate
    ? {
      ...(addressLine1 !== undefined ? { addressLine1: addressLine1 ?? null } : {}),
      ...(addressLine2 !== undefined ? { addressLine2: addressLine2 ?? null } : {}),
      ...(city !== undefined ? { city: city ?? null } : {}),
      ...(state !== undefined ? { state: state ?? null } : {}),
      ...(zipCode !== undefined ? { zipCode: zipCode ?? null } : {}),
      ...(country !== undefined ? { country: country ?? null } : {}),
      ...(householdName !== undefined ? { householdName: householdName || null } : {}),
    }
    : {
      addressLine1: addressLine1 ?? null,
      addressLine2: addressLine2 ?? null,
      city: city ?? null,
      state: state ?? null,
      zipCode: zipCode ?? null,
      country: country ?? null,
    };

  let resolvedMembers: HouseholdMemberDTO[] | undefined;

  if (submittedMembers && submittedMembers.length > 0) {
    const seenSubmittedIds = new Set<string>();
    for (const item of submittedMembers) {
      if (seenSubmittedIds.has(item.id)) {
        return NextResponse.json(
          { success: false, error: 'Duplicate household member IDs are not allowed.' },
          { status: 400 }
        );
      }
      seenSubmittedIds.add(item.id);
    }

    const dbMembers =
      memberDelegate && existing.id
        ? await memberDelegate.findMany!({
          where: { invitationCodeId: existing.id },
          orderBy: { displayOrder: 'asc' },
        })
        : undefined;
    const baselineMembers = deriveHouseholdMembersFromInvitation({
      ...existing,
      members: Array.isArray(dbMembers) && dbMembers.length > 0 ? dbMembers : undefined,
    });
    const dbIds = new Set((dbMembers ?? []).map((m) => m.id));

    const baselinePrimary =
      baselineMembers.find((m) => m.role === 'PRIMARY') ?? baselineMembers[0];
    const existingPartnerChildMembers = baselineMembers.filter(
      (m) => m.id !== baselinePrimary?.id && (m.role === 'PARTNER' || m.role === 'CHILD')
    );
    const existingPartnerChildIds = new Set(existingPartnerChildMembers.map((m) => m.id));
    const persistedPlusOneMembers = (dbMembers ?? []).filter(
      (m) => m.id !== baselinePrimary?.id && m.role === 'PLUS_ONE'
    );

    const submittedPrimary =
      (baselinePrimary
        ? submittedMembers.find((m) => m.id === baselinePrimary.id)
        : undefined) ?? submittedMembers.find((m) => m.role === 'PRIMARY');

    if (submittedPrimary && !submittedPrimary.fullName.trim()) {
      return NextResponse.json(
        {
          success: false,
          error: `Guest name is required and must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
        },
        { status: 400 }
      );
    }

    const submittedCompanions = submittedMembers.filter((m) => m !== submittedPrimary);
    for (const comp of submittedCompanions) {
      if (existingPartnerChildIds.has(comp.id) && !comp.fullName.trim()) {
        return NextResponse.json(
          {
            success: false,
            error: `Guest name is required and must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
          },
          { status: 400 }
        );
      }
    }

    const submittedPlusOnes = submittedCompanions.filter(
      (m) => !existingPartnerChildIds.has(m.id)
    );
    const allocations = Math.max(0, existing.plusOneAllocations ?? 0);
    const maxPlusOneCompanions = Math.max(allocations, persistedPlusOneMembers.length);

    if (submittedPlusOnes.length > maxPlusOneCompanions) {
      return NextResponse.json(
        {
          success: false,
          error:
            maxPlusOneCompanions === 0
              ? 'Plus-one guests are not allocated for your invitation.'
              : `Companion count (${submittedPlusOnes.length}) exceeds your allocated plus-one limit of ${maxPlusOneCompanions}.`,
        },
        { status: 400 }
      );
    }

    const submittedById = new Map(submittedMembers.map((m) => [m.id, m]));
    const persistMemberRecord = async (
      candidate: HouseholdMemberDTO
    ): Promise<HouseholdMemberDTO> => {
      const copy: HouseholdMemberDTO = { ...candidate };
      if (memberDelegate && existing.id) {
        if (dbIds.has(copy.id) && typeof memberDelegate.update === 'function') {
          await memberDelegate.update({
            where: { id: copy.id },
            data: {
              fullName: copy.fullName,
              firstName: copy.firstName,
              lastName: copy.lastName,
              email: copy.email,
              phone: copy.phone,
              dietaryNotes: copy.dietaryNotes,
            },
          });
        } else if (!dbIds.has(copy.id) && typeof memberDelegate.create === 'function') {
          const created = await memberDelegate.create({
            data: {
              invitationCodeId: existing.id,
              fullName: copy.fullName,
              firstName: copy.firstName,
              lastName: copy.lastName,
              role: copy.role,
              email: copy.email,
              phone: copy.phone,
              dietaryNotes: copy.dietaryNotes,
              tags: copy.tags,
              displayOrder: copy.displayOrder,
              seatNumber: copy.seatNumber,
            },
          });
          copy.id = created.id;
          dbIds.add(created.id);
        }
      }
      return copy;
    };

    const applyIncomingPatch = (
      base: HouseholdMemberDTO,
      incoming: (typeof submittedMembers)[number] | undefined,
      fallbackFullName: string
    ): HouseholdMemberDTO => {
      if (!incoming) {
        return { ...base };
      }
      const nextFullName = incoming.fullName.trim() || fallbackFullName;
      const split = splitMemberFullName(nextFullName);
      const nextEmail =
        incoming.email !== undefined
          ? incoming.email
            ? incoming.email.trim()
            : null
          : base.email;
      const nextPhone =
        incoming.phone !== undefined
          ? incoming.phone
            ? incoming.phone.trim()
            : null
          : base.phone;
      const nextDietary =
        incoming.dietaryNotes !== undefined
          ? incoming.dietaryNotes && incoming.dietaryNotes.trim()
            ? incoming.dietaryNotes.trim()
            : null
          : base.dietaryNotes;

      return {
        ...base,
        fullName: nextFullName,
        firstName: split.firstName,
        lastName: split.lastName,
        email: nextEmail,
        phone: nextPhone,
        dietaryNotes: nextDietary,
      };
    };

    const nextMembers: HouseholdMemberDTO[] = [];

    // 1. Primary member
    if (baselinePrimary) {
      const patchedPrimary = applyIncomingPatch(
        { ...baselinePrimary, displayOrder: 0 },
        submittedPrimary,
        baselinePrimary.fullName
      );
      nextMembers.push(await persistMemberRecord(patchedPrimary));
    }

    // 2. Existing PARTNER and CHILD household members
    for (const pcMember of existingPartnerChildMembers) {
      const incoming = submittedById.get(pcMember.id);
      const patched = applyIncomingPatch(
        { ...pcMember, displayOrder: nextMembers.length },
        incoming,
        pcMember.fullName
      );
      nextMembers.push(await persistMemberRecord(patched));
    }

    // 3. Bounded PLUS_ONE slots (matched by ID first, then remaining baseline PLUS_ONE pool, then synthetic slots)
    const baselinePlusOnePool = baselineMembers.filter(
      (m) => m.id !== baselinePrimary?.id && m.role === 'PLUS_ONE'
    );
    const usedPoolIds = new Set<string>();
    const matchedPlusOnePairs: Array<{
      base: HouseholdMemberDTO;
      incoming?: (typeof submittedMembers)[number];
    }> = [];

    const unmatchedIncoming: Array<(typeof submittedMembers)[number]> = [];
    for (const incoming of submittedPlusOnes) {
      const exactMatch = baselinePlusOnePool.find(
        (m) => m.id === incoming.id && !usedPoolIds.has(m.id)
      );
      if (exactMatch) {
        usedPoolIds.add(exactMatch.id);
        matchedPlusOnePairs.push({ base: exactMatch, incoming });
      } else {
        unmatchedIncoming.push(incoming);
      }
    }

    for (const incoming of unmatchedIncoming) {
      const nextAvailable = baselinePlusOnePool.find((m) => !usedPoolIds.has(m.id));
      if (nextAvailable) {
        usedPoolIds.add(nextAvailable.id);
        matchedPlusOnePairs.push({ base: nextAvailable, incoming });
      } else {
        const slotNum = matchedPlusOnePairs.length + 1;
        const placeholder = `Plus-One #${slotNum}`;
        matchedPlusOnePairs.push({
          base: {
            id: `${existing.id}-plus-one-${slotNum}`,
            invitationCodeId: existing.id,
            fullName: placeholder,
            firstName: 'Plus-One',
            lastName: `#${slotNum}`,
            role: 'PLUS_ONE',
            email: null,
            phone: null,
            dietaryNotes: null,
            tags: [],
            displayOrder: nextMembers.length + matchedPlusOnePairs.length,
            seatNumber: null,
          },
          incoming,
        });
      }
    }

    // Preserve any remaining baseline PLUS_ONE slots (resetting unclaimed ones if guest omitted them, unless responded)
    const respondedMemberIds = new Set<string>();
    const rsvpDelegate = (
      prisma as unknown as {
        subEventMemberRsvp?: {
          findMany?: (args: {
            where: { householdMemberId: { in: string[] } };
            select: { householdMemberId: true };
          }) => Promise<Array<{ householdMemberId: string }>>;
        };
      }
    )?.subEventMemberRsvp;
    const remainingPool = baselinePlusOnePool.filter((m) => !usedPoolIds.has(m.id));
    const remainingDbIds = remainingPool.map((m) => m.id).filter((id) => dbIds.has(id));
    if (remainingDbIds.length > 0 && rsvpDelegate && typeof rsvpDelegate.findMany === 'function') {
      const rsvps = await rsvpDelegate.findMany({
        where: { householdMemberId: { in: remainingDbIds } },
        select: { householdMemberId: true },
      });
      for (const r of rsvps ?? []) {
        respondedMemberIds.add(r.householdMemberId);
      }
    }

    for (const leftover of remainingPool) {
      usedPoolIds.add(leftover.id);
      if (respondedMemberIds.has(leftover.id)) {
        matchedPlusOnePairs.push({ base: leftover, incoming: undefined });
      } else {
        const slotNum = matchedPlusOnePairs.length + 1;
        const placeholder = `Plus-One #${slotNum}`;
        matchedPlusOnePairs.push({
          base: leftover,
          incoming: {
            id: leftover.id,
            fullName: placeholder,
            email: null,
            phone: null,
            dietaryNotes: null,
          },
        });
      }
    }

    let plusOneOrdinal = 0;
    for (const pair of matchedPlusOnePairs) {
      plusOneOrdinal += 1;
      const placeholderName = `Plus-One #${plusOneOrdinal}`;
      const patched = applyIncomingPatch(
        { ...pair.base, role: 'PLUS_ONE', displayOrder: nextMembers.length },
        pair.incoming,
        placeholderName
      );
      nextMembers.push(await persistMemberRecord(patched));
    }

    resolvedMembers = nextMembers;
    const primary = nextMembers.find((m) => m.role === 'PRIMARY') ?? nextMembers[0];
    if (primary) {
      updateData.guestName = primary.fullName;
      updateData.email = primary.email;
    }
    updateData.dietaryNotes = mergeDietaryNotes(nextMembers.map((m) => m.dietaryNotes));

    const companions = nextMembers.filter((m) => m.id !== primary?.id);
    if (companions.length > 0) {
      const firstCompanion = companions[0];
      const firstIsPlaceholder =
        firstCompanion.role === 'PLUS_ONE' && isPlaceholderPlusOneName(firstCompanion.fullName);
      updateData.plusOneFirstName = firstIsPlaceholder ? null : firstCompanion.firstName;
      updateData.plusOneLastName = firstIsPlaceholder ? null : firstCompanion.lastName;
      const nextExtra = parseExtraObject(existing.extraFields);
      const namedCompanions = companions
        .filter((c) => !(c.role === 'PLUS_ONE' && isPlaceholderPlusOneName(c.fullName)))
        .map((c) => c.fullName);
      if (namedCompanions.length > 0) {
        nextExtra.plusOneNames = namedCompanions;
      } else {
        delete nextExtra.plusOneNames;
      }
      if (primary?.phone) {
        nextExtra.phone = primary.phone;
      }
      updateData.extraFields = nextExtra as Prisma.InputJsonValue;
    } else if (primary?.phone) {
      const nextExtra = parseExtraObject(existing.extraFields);
      nextExtra.phone = primary.phone;
      updateData.extraFields = nextExtra as Prisma.InputJsonValue;
    }
  }

  const updated = await prisma.invitationCode.update({
    where: { code: session.code.toUpperCase() },
    data: updateData,
  });

  updateHydratedGuestInvitation(
    session.code,
    {
      guestName: updated.guestName ?? existing.guestName,
      householdName: updated.householdName ?? existing.householdName ?? null,
      email: updated.email ?? existing.email ?? null,
      dietaryNotes: updated.dietaryNotes ?? existing.dietaryNotes ?? null,
      plusOneFirstName: updated.plusOneFirstName ?? existing.plusOneFirstName ?? null,
      plusOneLastName: updated.plusOneLastName ?? existing.plusOneLastName ?? null,
      extraFields: updated.extraFields ?? existing.extraFields ?? null,
      addressLine1: updated.addressLine1 ?? null,
      addressLine2: updated.addressLine2 ?? null,
      city: updated.city ?? null,
      state: updated.state ?? null,
      zipCode: updated.zipCode ?? null,
      country: updated.country ?? null,
      ...(resolvedMembers
        ? {
          members: resolvedMembers.map((m, idx) => ({
            id: m.id,
            invitationCodeId: m.invitationCodeId ?? existing.id,
            fullName: m.fullName,
            firstName: m.firstName ?? null,
            lastName: m.lastName ?? null,
            role: m.role,
            email: m.email ?? null,
            phone: m.phone ?? null,
            dietaryNotes: m.dietaryNotes ?? null,
            tags: m.tags,
            displayOrder: m.displayOrder ?? idx,
            seatNumber: m.seatNumber ?? null,
          })),
        }
        : {}),
    },
    req
  );

  return NextResponse.json({
    success: true,
    data: {
      guestName: updated.guestName,
      code: updated.code,
      addressLine1: updated.addressLine1 || '',
      addressLine2: updated.addressLine2 || '',
      city: updated.city || '',
      state: updated.state || '',
      zipCode: updated.zipCode || '',
      country: updated.country || '',
      ...(isRosterUpdate || resolvedMembers
        ? {
          householdName: updated.householdName || '',
          plusOneAllocations: Math.max(
            0,
            updated.plusOneAllocations ?? existing.plusOneAllocations ?? 0
          ),
          members:
            resolvedMembers ??
            deriveHouseholdMembersFromInvitation({
              ...updated,
            }),
        }
        : {}),
    },
  });
});
