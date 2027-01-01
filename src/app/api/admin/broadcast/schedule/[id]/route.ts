import { NextRequest } from 'next/server';
import { apiData } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { BroadcastService } from '@/features/broadcast';
import { resolveVerifiedAdminSiteId } from '../../routeHelper';

export const DELETE = withApiMiddleware(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const siteId = resolveVerifiedAdminSiteId(req);
  const { id } = await context.params;

  if (!id) {
    throw new ApiError(400, 'Broadcast ID is required.');
  }

  try {
    const cancelled = await BroadcastService.cancelScheduledBroadcast(id, siteId);
    return apiData(cancelled);
  } catch (error: unknown) {
    if (error instanceof ApiError) {
      throw error;
    }
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'Failed to cancel scheduled broadcast.';
    throw new ApiError(400, message);
  }
});
