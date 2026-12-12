import { NextRequest, NextResponse } from 'next/server';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import {
  PRIVATE_SESSION_HEADERS,
  getGuestInviteSession,
  issueGuestInviteSession,
  setGuestInviteSessionCookie,
} from '@/core/auth/guestInviteSession';
import {
  ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY,
  buildGuestNameSearchWhere,
  findFallbackGuestSearchCandidates,
} from '@/core/auth/guestSearch.server';
import { getAppConfig } from '@/lib/config';
import { isBootstrapFlagEnabled } from '@/lib/guestPortalBootstrap';
import { prisma } from '@/lib/prisma';
import { ApiError } from '@/utils/ApiError';
import { assertJsonContentType } from '@/utils/contentType';
import {
  filterInvitationsByVerifier,
  findMatchingInvitationsByName,
  parseGuestLookupFullName,
} from '@/utils/guestSignInRecovery';
import { GuestNameLookupSchema } from '@/utils/validation';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';

const UNIFORM_NOT_FOUND_MESSAGE =
  'We could not find a matching household. Please check the spelling of your first and last name, or enter your personal invitation code.';

const DISAMBIGUATION_REQUIRED_MESSAGE =
  'Multiple households match that name. Please enter one additional detail—such as a partner or co-guest name, email address, or postal code—to confirm your household.';

const NAME_LOOKUP_INCLUDE = {
  members: ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY,
};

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
    where: buildGuestNameSearchWhere(parsedName.data),
    include: NAME_LOOKUP_INCLUDE,
    take: 50,
  });

  let matchedInvitations = findMatchingInvitationsByName(candidates, parsedName.data);

  if (matchedInvitations.length === 0) {
    const fallbackCandidates = await findFallbackGuestSearchCandidates({
      include: NAME_LOOKUP_INCLUDE,
    });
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
      return apiJson(
        {
          success: false,
          status: 'disambiguation_required',
          requiresVerifier: true,
          message: DISAMBIGUATION_REQUIRED_MESSAGE,
        },
        { status: 200, headers: PRIVATE_SESSION_HEADERS, skipAuthLockout: true }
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

  const { token, bootstrap } = await issueGuestInviteSession(selectedInvite, request, {
    includeBootstrap,
  });

  const response = apiJson(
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
