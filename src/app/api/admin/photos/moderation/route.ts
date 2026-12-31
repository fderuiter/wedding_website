import { NextRequest } from 'next/server';
import { contentService, QueuePhotoModerationSchema } from '@/features/content';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import {
  handleBatchPhotoModeration,
  handleSinglePhotoModeration,
} from './batchHandler';

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const config = await getAppConfig();
  if (!isFeatureEnabled('gallery', config.modules)) {
    throw new ApiError(404, "Feature 'gallery' is disabled");
  }

  const url = request.nextUrl || (request.url ? new URL(request.url) : null);
  const pageParam = url?.searchParams?.get('page');
  const limitParam = url?.searchParams?.get('limit');

  const page = pageParam !== null && pageParam !== undefined && pageParam !== '' ? parseInt(pageParam, 10) : undefined;
  const limit = limitParam !== null && limitParam !== undefined && limitParam !== '' ? parseInt(limitParam, 10) : undefined;

  const result: any = await contentService.getPendingPhotos({ page, limit });

  const photos = Array.isArray(result) ? ((result as any).photos || result) : (result?.photos || []);
  const total = typeof result?.total === 'number' ? result.total : photos.length;
  const curLimit =
    typeof result?.limit === 'number' && result.limit > 0
      ? result.limit
      : limit && !isNaN(limit) && limit > 0
        ? Math.min(limit, 100)
        : 50;
  const totalPages =
    typeof result?.totalPages === 'number'
      ? result.totalPages
      : total > 0 && curLimit > 0
        ? Math.ceil(total / curLimit)
        : 0;
  const rawPage =
    typeof result?.page === 'number' && result.page >= 1
      ? result.page
      : page && !isNaN(page) && page >= 1
        ? page
        : 1;
  const curPage = total > 0 && totalPages > 0 ? Math.min(rawPage, totalPages) : 1;

  return apiJson(
    {
      success: true,
      pendingCount: total,
      count: photos.length,
      photos: photos,
      data: photos,
      pagination: {
        page: curPage,
        limit: curLimit,
        total: total,
        totalPages: totalPages,
      },
    },
    {
      headers: {
        'X-Total-Count': String(total),
        'X-Page': String(curPage),
        'X-Limit': String(curLimit),
        'X-Total-Pages': String(totalPages),
      },
    }
  );
});

export const PATCH = withApiMiddleware(async (request: NextRequest) => {
  const config = await getAppConfig();
  if (!isFeatureEnabled('gallery', config.modules)) {
    throw new ApiError(404, "Feature 'gallery' is disabled");
  }

  const body = await parseJsonRequestBody<Record<string, any>>(request);

  const isBatchPayload = Boolean(
    body &&
    typeof body === 'object' &&
    (Array.isArray(body.ids) || Array.isArray(body.photoIds) || Array.isArray(body.nodeIds) || Array.isArray(body.id))
  );

  const moderateSinglePhoto = handleSinglePhotoModeration;
  if (isBatchPayload) {
    return handleBatchPhotoModeration(body);
  }

  const parsed = QueuePhotoModerationSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, parsed.error.issues[0]?.message || 'Invalid moderation payload');
  }

  const id = (parsed.data.id || parsed.data.nodeId || parsed.data.photoId)!;
  return moderateSinglePhoto(id, parsed.data, { revalidateGalleryPaths: true });
});

