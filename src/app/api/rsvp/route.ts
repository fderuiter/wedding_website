import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import {
  subEventService,
  sendRsvpConfirmationEmail,
  SubEventRsvpBatchSubmissionSchema,
  SubEventRsvpSubmissionItemSchema,
  type RsvpEmailReceipt,
} from '@/features/sub-events';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';

export const POST = withApiMiddleware(async (request: NextRequest) => {
  const session = await getGuestInviteSession(request);

  if (!session || !session.code) {
    throw new ApiError(401, 'Unauthorized: Please log in with your invitation code to submit RSVPs.');
  }

  const body = await parseJsonRequestBody<Record<string, unknown>>(request);

  let submissions = [];
  let partyMembers:
    | Array<{ id: string; fullName: string; dietaryNotes?: string | null }>
    | undefined;

  if (body && Array.isArray(body.rsvps)) {
    const parseResult = SubEventRsvpBatchSubmissionSchema.safeParse(body);
    if (!parseResult.success) {
      throw new ApiError(400, 'Invalid RSVP submission format: ' + parseResult.error.issues.map(i => i.message).join(', '));
    }
    submissions = parseResult.data.rsvps;
    partyMembers = parseResult.data.partyMembers;
  } else if (body && body.subEventId) {
    const parseResult = SubEventRsvpSubmissionItemSchema.safeParse(body);
    if (!parseResult.success) {
      throw new ApiError(400, 'Invalid RSVP submission format: ' + parseResult.error.issues.map(i => i.message).join(', '));
    }
    submissions = [parseResult.data];
  } else {
    throw new ApiError(400, 'Invalid RSVP payload format. Expected { subEventId, status } or { rsvps: [...] }.');
  }

  const updatedRsvps =
    partyMembers && partyMembers.length > 0
      ? await subEventService.submitSubEventRsvps(session.code, submissions, undefined, {
        partyMembers,
      })
      : await subEventService.submitSubEventRsvps(session.code, submissions);

  const emailReceipt: RsvpEmailReceipt = await sendRsvpConfirmationEmail({
    invitationCode: session.code,
    submittedRsvps: updatedRsvps,
  }).catch(() => ({ status: 'failed' as const }));

  return NextResponse.json({
    success: true,
    data: updatedRsvps,
    emailReceipt,
  });
});
