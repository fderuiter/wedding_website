import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { subEventService } from '@/features/sub-events';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import { UpdateSubEventAccessSchema, GetAccessMatrixQuerySchema } from '@/features/sub-events';

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const url = new URL(request.url);
  const rawParams = {
    page: url.searchParams.get('page') || undefined,
    limit: url.searchParams.get('limit') || undefined,
    search: url.searchParams.get('search') || undefined,
    partyTag: url.searchParams.get('partyTag') || undefined,
    partyGroup: url.searchParams.get('partyGroup') || undefined,
    householdName: url.searchParams.get('householdName') || undefined,
    includeGrants: url.searchParams.get('includeGrants') || undefined,
    grantsOnly: url.searchParams.get('grantsOnly') || undefined,
  };

  const parsed = GetAccessMatrixQuerySchema.parse(rawParams);
  const data = parsed.grantsOnly
    ? await subEventService.getGrantCatalog()
    : await subEventService.getAccessMatrix(parsed);
  return NextResponse.json({
    success: true,
    data,
  });
});

export const PUT = withApiMiddleware(async (request: NextRequest) => {
  const body = await parseJsonRequestBody(request);
  const parseResult = UpdateSubEventAccessSchema.safeParse(body);
  if (!parseResult.success) {
    throw new ApiError(400, 'Invalid request body: ' + parseResult.error.issues.map(i => i.message).join(', '));
  }

  const { invitationCodeId, allowedSubEventIds } = parseResult.data;
  const result = await subEventService.updateInvitationSubEventAccess(invitationCodeId, allowedSubEventIds);

  return NextResponse.json({
    success: true,
    data: result,
  });
});
