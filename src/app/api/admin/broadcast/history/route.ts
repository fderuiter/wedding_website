import { NextRequest } from 'next/server';
import { apiData } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { BroadcastService } from '@/features/broadcast';
import {
  buildAdminPaginationHeaders,
  parseAdminPaginationParams,
} from '@/utils/adminPagination';
import { resolveVerifiedAdminSiteId } from '../routeHelper';

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const siteId = resolveVerifiedAdminSiteId(request);
  const { searchParams } = new URL(request.url, 'http://localhost');

  const pagination = parseAdminPaginationParams(searchParams, { maxLimit: 100 });
  if (!pagination.ok) {
    throw new ApiError(400, pagination.error);
  }
  const { limit, page } = pagination;

  try {
    const [history, rawTotal] = await Promise.all([
      BroadcastService.getBroadcastHistory({ page, limit, siteId }),
      typeof BroadcastService.countBroadcastHistory === 'function'
        ? BroadcastService.countBroadcastHistory(siteId)
        : Promise.resolve(undefined),
    ]);

    const total = typeof rawTotal === 'number' ? rawTotal : history.length;
    const responseHeaders = buildAdminPaginationHeaders({
      total,
      page,
      limit,
      itemCount: history.length,
      lastItemId: history[history.length - 1]?.id,
    });

    return apiData(history, { headers: responseHeaders });
  } catch (error: unknown) {
    if (error instanceof ApiError) {
      throw error;
    }
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'Failed to fetch broadcast history.';
    throw new ApiError(500, message);
  }
});
