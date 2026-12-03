import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { contentService, QueuePhotoModerationSchema } from '@/features/content';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { handleBatchPhotoModeration } from './batchHandler';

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
  const curPage = result?.page || (page && !isNaN(page) ? page : 1);
  const curLimit = result?.limit || (limit && !isNaN(limit) ? limit : 50);
  const totalPages = typeof result?.totalPages === 'number' ? result.totalPages : (curLimit > 0 ? Math.ceil(total / curLimit) : 1);

  return NextResponse.json(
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

  if (isBatchPayload) {
    return handleBatchPhotoModeration(body);
  }

  const parsed = QueuePhotoModerationSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, parsed.error.issues[0]?.message || 'Invalid moderation payload');
  }

  const id = (parsed.data.id || parsed.data.nodeId || parsed.data.photoId)!;
  const action: 'approve' | 'reject' = parsed.data.action
    ? (String(parsed.data.action).toLowerCase() as 'approve' | 'reject')
    : String(parsed.data.status).toUpperCase() === 'APPROVED'
      ? 'approve'
      : 'reject';

  const hasMetadataOverrides =
    parsed.data.caption !== undefined || parsed.data.uploaderName !== undefined;
  const result = hasMetadataOverrides
    ? await contentService.moderatePhoto(id, action, 'Admin', {
      caption: parsed.data.caption,
      uploaderName: parsed.data.uploaderName,
    })
    : await contentService.moderatePhoto(id, action, 'Admin');

  try {
    revalidatePath('/photos');
    revalidatePath('/photos/slideshow');
  } catch {
    // Ignore outside Next.js request context
  }

  return NextResponse.json({
    success: true,
    message: `Photo ${action}d successfully`,
    data: result,
  });
});

