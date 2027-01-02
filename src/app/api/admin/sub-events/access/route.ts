import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { subEventService } from '@/features/sub-events';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import { UpdateSubEventAccessSchema, GetAccessMatrixQuerySchema } from '@/features/sub-events';

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const url = new URL(request.url);
  const rawInvitationCodeIds = url.searchParams.getAll('invitationCodeIds');
  const rawParams = {
    page: url.searchParams.get('page') || undefined,
    limit: url.searchParams.get('limit') || undefined,
    search: url.searchParams.get('search') || undefined,
    partyTag: url.searchParams.get('partyTag') || undefined,
    partyGroup: url.searchParams.get('partyGroup') || undefined,
    householdName: url.searchParams.get('householdName') || undefined,
    includeAllAllowedIds: url.searchParams.get('includeAllAllowedIds') || undefined,
    includeFilterOptions: url.searchParams.get('includeFilterOptions') || undefined,
    includeSubEventMetadata: url.searchParams.get('includeSubEventMetadata') || undefined,
    invitationCodeIds: rawInvitationCodeIds.length > 0 ? rawInvitationCodeIds : undefined,
  };

  const parseResult = GetAccessMatrixQuerySchema.safeParse(rawParams);
  if (!parseResult.success) {
    throw new ApiError(
      400,
      'Invalid query parameters: ' + parseResult.error.issues.map((i) => i.message).join(', ')
    );
  }
  const matrix = await subEventService.getAccessMatrix(parseResult.data);
  return apiJson({
    success: true,
    data: matrix,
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

  return apiJson({
    success: true,
    data: result,
  });
});
