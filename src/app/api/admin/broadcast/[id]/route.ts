import { NextRequest } from 'next/server';
import { apiData } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { BroadcastService, type BroadcastRecipientStatus } from '@/features/broadcast';
import {
  buildAdminPaginationHeaders,
  parseAdminPaginationParams,
} from '@/utils/adminPagination';
import { resolveVerifiedAdminSiteId } from '../routeHelper';

const VALID_RECIPIENT_STATUSES = new Set<BroadcastRecipientStatus>([
  'PENDING',
  'SENT',
  'FAILED',
  'VIEWED',
]);

export const GET = withApiMiddleware(
  async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const siteId = resolveVerifiedAdminSiteId(req);
    const { id } = await context.params;

    if (!id || !id.trim()) {
      throw new ApiError(400, 'Broadcast ID is required.');
    }

    const { searchParams } = new URL(req.url, 'http://localhost');

    const parsedPagination = parseAdminPaginationParams(searchParams, { maxLimit: 100 });
    if (!parsedPagination.ok) {
      throw new ApiError(400, parsedPagination.error);
    }
    const { limit, page } = parsedPagination;

    let status: BroadcastRecipientStatus | undefined;
    if (searchParams.has('status')) {
      const rawStatus = searchParams.get('status')?.trim();
      if (!rawStatus || !VALID_RECIPIENT_STATUSES.has(rawStatus as BroadcastRecipientStatus)) {
        throw new ApiError(400, 'Invalid status parameter');
      }
      status = rawStatus as BroadcastRecipientStatus;
    }

    let broadcast;
    try {
      broadcast = await BroadcastService.getBroadcastById(id.trim(), {
        page,
        limit,
        siteId,
        ...(status ? { status } : {}),
      });
    } catch (error: unknown) {
      if (error instanceof ApiError) {
        throw error;
      }
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'Failed to fetch broadcast details.';
      throw new ApiError(500, message);
    }

    if (!broadcast) {
      throw new ApiError(404, 'Broadcast message not found.');
    }

    const pagination = broadcast.recipientsPagination ?? {
      page,
      limit,
      total: Array.isArray(broadcast.recipients) ? broadcast.recipients.length : 0,
      totalPages:
        Array.isArray(broadcast.recipients) && broadcast.recipients.length > 0
          ? Math.ceil(broadcast.recipients.length / limit)
          : 0,
    };

    const responseHeaders = buildAdminPaginationHeaders({
      total: pagination.total,
      page: pagination.page,
      limit: pagination.limit,
      includeNextCursor: false,
    });

    return apiData(broadcast, { headers: responseHeaders });
  }
);
