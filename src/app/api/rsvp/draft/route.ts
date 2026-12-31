import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { RsvpDraftPatchSchema, subEventService } from '@/features/sub-events';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';

/**
 * Retrieves the authenticated household's server-saved RSVP & postal draft.
 * Strictly requires a database-verified guest invitation session (passcode-only sessions receive 401).
 */
export const GET = withApiMiddleware(async (request: NextRequest) => {
  const session = await getGuestInviteSession(request);

  if (!session || !session.code) {
    throw new ApiError(
      401,
      'Unauthorized: Please sign in with your household invitation code to access RSVP drafts.'
    );
  }

  const draft =
    typeof subEventService.getRsvpDraftForGuest === 'function'
      ? await subEventService.getRsvpDraftForGuest(session.code)
      : null;

  return apiJson({
    success: true,
    data: {
      rsvpDraft: draft,
    },
  });
});

/**
 * Saves or clears a partial household RSVP, party roster, or postal address draft
 * in InvitationCode.extraFields without marking InvitationCode.used = true.
 */
export const PATCH = withApiMiddleware(async (request: NextRequest) => {
  const session = await getGuestInviteSession(request);

  if (!session || !session.code) {
    throw new ApiError(
      401,
      'Unauthorized: Please sign in with your household invitation code to save RSVP drafts.'
    );
  }

  const rsvpStatus =
    typeof subEventService.getRsvpStatus === 'function'
      ? await subEventService.getRsvpStatus()
      : undefined;
  if (rsvpStatus && !rsvpStatus.isOpen) {
    throw new ApiError(403, rsvpStatus.closedMessage);
  }

  const body = await parseJsonRequestBody<Record<string, unknown>>(request);
  const parseResult = RsvpDraftPatchSchema.safeParse(body);
  if (!parseResult.success) {
    throw new ApiError(
      400,
      'Invalid RSVP draft payload: ' + parseResult.error.issues.map((i) => i.message).join(', ')
    );
  }

  const savedDraft = await subEventService.saveRsvpDraftForGuest(session.code, parseResult.data);

  return apiJson({
    success: true,
    data: {
      rsvpDraft: savedDraft,
    },
  });
});
