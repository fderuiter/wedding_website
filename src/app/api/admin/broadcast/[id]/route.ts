import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { BroadcastService, type BroadcastRecipientStatus } from '@/features/broadcast';

const VALID_RECIPIENT_STATUSES = new Set<BroadcastRecipientStatus>([
  'PENDING',
  'SENT',
  'FAILED',
  'VIEWED',
]);

export const GET = withApiMiddleware(
  async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { id } = await context.params;

    if (!id || !id.trim()) {
      throw new ApiError(400, 'Broadcast ID is required.');
    }

    const { searchParams } = new URL(req.url, 'http://localhost');

    let limit = 50;
    if (searchParams.has('limit')) {
      const rawLimit = searchParams.get('limit');
      if (rawLimit === null || rawLimit.trim() === '' || !/^-?\d+$/.test(rawLimit.trim())) {
        throw new ApiError(400, 'Invalid limit parameter');
      }
      const parsedLimit = parseInt(rawLimit.trim(), 10);
      if (parsedLimit <= 0) {
        throw new ApiError(400, 'Invalid limit parameter');
      }
      limit = Math.min(parsedLimit, 100);
    }

    const MAX_PG_INT32 = 2147483647;
    let page = 1;
    if (searchParams.has('page')) {
      const rawPage = searchParams.get('page');
      if (rawPage === null || rawPage.trim() === '' || !/^-?\d+$/.test(rawPage.trim())) {
        throw new ApiError(400, 'Invalid page parameter');
      }
      const parsedPage = parseInt(rawPage.trim(), 10);
      if (
        !Number.isSafeInteger(parsedPage) ||
        parsedPage < 1 ||
        (parsedPage - 1) * limit > MAX_PG_INT32
      ) {
        throw new ApiError(400, 'Invalid page parameter');
      }
      page = parsedPage;
    }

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
        ...(status ? { status } : {}),
      });
    } catch (error: unknown) {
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

    const responseHeaders: Record<string, string> = {
      'X-Total-Count': String(pagination.total),
      'X-Page': String(pagination.page),
      'X-Limit': String(pagination.limit),
      'X-Total-Pages': String(pagination.totalPages),
      'X-Per-Page': String(pagination.limit),
      'X-Current-Page': String(pagination.page),
      'X-Has-Next-Page': String(pagination.page < pagination.totalPages),
      'X-Has-Prev-Page': String(pagination.page > 1),
      'Access-Control-Expose-Headers':
        'X-Total-Count, X-Page, X-Limit, X-Total-Pages, X-Per-Page, X-Current-Page, X-Has-Next-Page, X-Has-Prev-Page',
    };

    return NextResponse.json(broadcast, { headers: responseHeaders });
  }
);
