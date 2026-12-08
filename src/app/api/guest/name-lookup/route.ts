import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import {
  GUEST_INVITE_COOKIE,
  getGuestInviteSession,
  setGuestInviteSessionCookie,
  signGuestInviteSessionToken,
  verifyGuestInviteSessionToken,
} from '@/core/auth/guestInviteSession';
import {
  resolveTenantClaimsForSigning,
  verifyNodeTenantClaims,
} from '@/core/auth/tenantClaims.node';
import { findVerifiedRequestCookie } from '@/core/auth/tokenCookieHelpers';
import { getAppConfig } from '@/lib/config';
import {
  buildGuestWorkspaceBootstrap,
  isBootstrapFlagEnabled,
} from '@/lib/guestPortalBootstrap';
import { prisma } from '@/lib/prisma';
import {
  buildHydratedGuestInvitation,
  setHydratedGuestInvitation,
} from '@/lib/requestContext';
import { ApiError } from '@/utils/ApiError';
import { assertJsonContentType } from '@/utils/contentType';
import {
  extractSignificantRecoveryNameSearchGroups,
  filterInvitationsByVerifier,
  findMatchingInvitationsByName,
  parseGuestLookupFullName,
} from '@/utils/guestSignInRecovery';
import { GuestNameLookupSchema } from '@/utils/validation';
import { withApiMiddleware } from '@/utils/withApiMiddleware';

const PRIVATE_SESSION_HEADERS = {
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
} as const;

const UNIFORM_NOT_FOUND_MESSAGE =
  'We could not find a matching household. Please check the spelling of your first and last name, or enter your personal invitation code.';

const DISAMBIGUATION_REQUIRED_MESSAGE =
  'Multiple households match that name. Please enter one additional detail—such as a partner or co-guest name, email address, or postal code—to confirm your household.';

const FALLBACK_CANDIDATE_LIMIT = 500;

const BASE_ELIGIBLE_WHERE: Prisma.InvitationCodeWhereInput = {
  isSample: false,
  NOT: [{ code: '' }, { partyTags: { has: 'address-collection' } }],
};

async function findFallbackNameLookupCandidates() {
  if (typeof prisma.$queryRaw === 'function') {
    const accentedRows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT ic.id
      FROM "InvitationCode" ic
      WHERE ic."isSample" = false
        AND ic.code <> ''
        AND NOT ('address-collection' = ANY(ic."partyTags"))
        AND (
          ic."guestName" ~ '[^[:ascii:]]'
          OR ic."plusOneFirstName" ~ '[^[:ascii:]]'
          OR ic."plusOneLastName" ~ '[^[:ascii:]]'
          OR EXISTS (
            SELECT 1
            FROM "HouseholdMember" hm
            WHERE hm."invitationCodeId" = ic.id
              AND hm.role <> 'CHILD'
              AND (
                hm."fullName" ~ '[^[:ascii:]]'
                OR hm."firstName" ~ '[^[:ascii:]]'
                OR hm."lastName" ~ '[^[:ascii:]]'
              )
          )
        )
      LIMIT ${FALLBACK_CANDIDATE_LIMIT}
    `;
    if (Array.isArray(accentedRows)) {
      if (accentedRows.length === 0) {
        return [];
      }
      return prisma.invitationCode.findMany({
        where: {
          ...BASE_ELIGIBLE_WHERE,
          id: { in: accentedRows.map((row) => row.id) },
        },
        include: {
          members: {
            orderBy: { displayOrder: 'asc' },
          },
        },
        take: FALLBACK_CANDIDATE_LIMIT,
      });
    }
  }

  return prisma.invitationCode.findMany({
    where: BASE_ELIGIBLE_WHERE,
    include: {
      members: {
        orderBy: { displayOrder: 'asc' },
      },
    },
    take: FALLBACK_CANDIDATE_LIMIT,
  });
}

function buildCandidateWhere(
  parsed: ReturnType<typeof parseGuestLookupFullName> & { ok: true }
): Prisma.InvitationCodeWhereInput {
  const nameGroups = extractSignificantRecoveryNameSearchGroups(parsed.data);
  const groupPredicates: Prisma.InvitationCodeWhereInput[] = nameGroups.map((variants) => ({
    OR: variants.flatMap((term): Prisma.InvitationCodeWhereInput[] => [
      { guestName: { contains: term, mode: 'insensitive' } },
      { plusOneFirstName: { contains: term, mode: 'insensitive' } },
      { plusOneLastName: { contains: term, mode: 'insensitive' } },
      {
        members: {
          some: {
            role: { not: 'CHILD' },
            OR: [
              { fullName: { contains: term, mode: 'insensitive' } },
              { firstName: { contains: term, mode: 'insensitive' } },
              { lastName: { contains: term, mode: 'insensitive' } },
            ],
          },
        },
      },
    ]),
  }));

  return {
    ...BASE_ELIGIBLE_WHERE,
    OR: [
      { guestName: { equals: parsed.data.fullName, mode: 'insensitive' } },
      ...(groupPredicates.length > 0 ? [{ AND: groupPredicates }] : []),
    ],
  };
}

export const POST = withApiMiddleware(async (request: NextRequest) => {
  assertJsonContentType(request);
  const { searchParams } = new URL(request.url);
  const includeBootstrap = isBootstrapFlagEnabled(searchParams.get('bootstrap'));

  const config = await getAppConfig();
  const rsvpAccessMode = config.rsvpAccessMode ?? 'PASSCODE_AND_NAME';

  if (rsvpAccessMode === 'CODE_ONLY') {
    return NextResponse.json(
      {
        success: false,
        error:
          'Household name lookup is disabled for this event. Please enter your personal invitation code.',
      },
      { status: 403, headers: PRIVATE_SESSION_HEADERS }
    );
  }

  if (rsvpAccessMode === 'PASSCODE_AND_NAME') {
    const [hasPasscode, isAdmin, existingInvite] = await Promise.all([
      isGuestRequest(request),
      isAdminRequest(request),
      getGuestInviteSession(request),
    ]);

    if (!hasPasscode && !isAdmin && !existingInvite) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Please sign in with the shared event passcode first, or enter your personal invitation code.',
        },
        { status: 401, headers: PRIVATE_SESSION_HEADERS }
      );
    }
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    throw new ApiError(400, 'Invalid JSON body.');
  }

  const schemaResult = GuestNameLookupSchema.safeParse(rawBody);
  if (!schemaResult.success) {
    throw new ApiError(
      400,
      schemaResult.error.issues[0]?.message || 'Please enter your full first and last name.'
    );
  }

  const parsedName = parseGuestLookupFullName(schemaResult.data.fullName);
  if (!parsedName.ok) {
    throw new ApiError(400, parsedName.error);
  }

  const candidates = await prisma.invitationCode.findMany({
    where: buildCandidateWhere(parsedName),
    include: {
      members: {
        orderBy: { displayOrder: 'asc' },
      },
    },
    take: 50,
  });

  let matchedInvitations = findMatchingInvitationsByName(candidates, parsedName.data);

  if (matchedInvitations.length === 0) {
    const fallbackCandidates = await findFallbackNameLookupCandidates();
    if (Array.isArray(fallbackCandidates) && fallbackCandidates.length > 0) {
      matchedInvitations = findMatchingInvitationsByName(fallbackCandidates, parsedName.data);
    }
  }

  if (matchedInvitations.length === 0) {
    return NextResponse.json(
      {
        success: false,
        error: UNIFORM_NOT_FOUND_MESSAGE,
      },
      { status: 404, headers: PRIVATE_SESSION_HEADERS }
    );
  }

  let selectedInvite = matchedInvitations.length === 1 ? matchedInvitations[0] : null;

  if (matchedInvitations.length > 1) {
    const rawVerifier = schemaResult.data.verifier?.trim() ?? '';
    if (!rawVerifier) {
      return NextResponse.json(
        {
          success: false,
          status: 'disambiguation_required',
          requiresVerifier: true,
          message: DISAMBIGUATION_REQUIRED_MESSAGE,
        },
        { status: 200, headers: PRIVATE_SESSION_HEADERS }
      );
    }

    const narrowed = filterInvitationsByVerifier(
      matchedInvitations,
      rawVerifier,
      parsedName.data
    );
    if (narrowed.length !== 1) {
      return NextResponse.json(
        {
          success: false,
          error: UNIFORM_NOT_FOUND_MESSAGE,
        },
        { status: 404, headers: PRIVATE_SESSION_HEADERS }
      );
    }

    selectedInvite = narrowed[0];
  }

  if (!selectedInvite) {
    return NextResponse.json(
      {
        success: false,
        error: UNIFORM_NOT_FOUND_MESSAGE,
      },
      { status: 404, headers: PRIVATE_SESSION_HEADERS }
    );
  }

  if (selectedInvite.id && typeof prisma.broadcastRecipient?.updateMany === 'function') {
    await prisma.broadcastRecipient.updateMany({
      where: {
        invitationCodeId: selectedInvite.id,
        status: 'SENT',
      },
      data: {
        status: 'VIEWED',
      },
    });
  }

  let token: string | null = null;
  if (
    typeof findVerifiedRequestCookie === 'function' &&
    typeof verifyGuestInviteSessionToken === 'function'
  ) {
    const verifiedExisting = await findVerifiedRequestCookie(
      GUEST_INVITE_COOKIE,
      request,
      async (candidate) => {
        const existingPayload = await verifyGuestInviteSessionToken(candidate);
        if (
          existingPayload &&
          existingPayload.code.trim().toUpperCase() === selectedInvite.code.trim().toUpperCase() &&
          existingPayload.guestName === selectedInvite.guestName &&
          (await verifyNodeTenantClaims(existingPayload, request))
        ) {
          return existingPayload;
        }
        return null;
      },
      { suppressErrors: true }
    );
    if (verifiedExisting) {
      token = verifiedExisting.token;
    }
  }

  if (!token) {
    const tenantClaims = await resolveTenantClaimsForSigning(request);
    token = await signGuestInviteSessionToken({
      code: selectedInvite.code,
      guestName: selectedInvite.guestName,
      ...tenantClaims,
    });
  }

  let bootstrap;
  if (includeBootstrap) {
    setHydratedGuestInvitation(
      buildHydratedGuestInvitation(
        selectedInvite as unknown as Record<string, unknown>,
        selectedInvite.code,
        selectedInvite.guestName
      ),
      request
    );
    bootstrap = await buildGuestWorkspaceBootstrap(selectedInvite.code, request);
  }

  const response = NextResponse.json(
    {
      success: true,
      status: 'authenticated',
      valid: true,
      guestName: selectedInvite.guestName,
      code: selectedInvite.code,
      ...(bootstrap ? { bootstrap } : {}),
    },
    { status: 200, headers: PRIVATE_SESSION_HEADERS }
  );

  setGuestInviteSessionCookie(response, token, request);
  return response;
});
