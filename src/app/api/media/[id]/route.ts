import { NextResponse, NextRequest } from 'next/server';
import { z } from 'zod';
import { mediaRepository } from '@/features/media';
import { apiData, apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { MediaUpdateSchema } from '@/features/media';
import { isAdminRequest } from '@/core/auth/auth.server';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';

export const PUT = withApiMiddleware(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  if (!(await isAdminRequest(request))) {
    throw new ApiError(401, 'Unauthorized');
  }
  const config = await getAppConfig();
  if (!isFeatureEnabled('gallery', config.modules)) {
    throw new ApiError(404, "Feature 'gallery' is disabled");
  }
  const { id } = await params;
  const body = await parseJsonRequestBody(request);
  
  const parsed = MediaUpdateSchema.safeParse(body);
  
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation failed', details: z.formatError(parsed.error) }, { status: 400 });
  }

  const updatedMedia = await mediaRepository.updateMedia(id, parsed.data);
  return apiData(updatedMedia);
});

export const DELETE = withApiMiddleware(async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  if (!(await isAdminRequest(request))) {
    throw new ApiError(401, 'Unauthorized');
  }
  const config = await getAppConfig();
  if (!isFeatureEnabled('gallery', config.modules)) {
    throw new ApiError(404, "Feature 'gallery' is disabled");
  }
  const { id } = await params;
  try {
    await mediaRepository.deleteMedia(id);
  } catch (err: unknown) {
    if (err instanceof ApiError) {
      throw err;
    }
    const code =
      err && typeof err === 'object' && 'code' in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === 'P2003') {
      throw new ApiError(
        409,
        'Cannot delete media asset because it is linked to an existing record. Unlink or replace the image first.'
      );
    }
    if (code === 'P2025') {
      throw new ApiError(404, 'Media asset not found');
    }
    throw err;
  }
  return apiJson({ success: true });
});
