import { UpdateFeaturesSchema, formatZodError } from '@/utils/validation';
import { NextRequest } from 'next/server';
import { contentService } from '@/features/content';
import { isMultisiteEnabled } from '@/lib/config';
import { getAdminTenantContext } from '@/lib/requestContext';
import { apiData, apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';

function resolveFeatureSiteId(request: NextRequest): string | undefined {
  if (!isMultisiteEnabled()) {
    return undefined;
  }
  const adminContext = getAdminTenantContext(request);
  if (!adminContext?.siteId) {
    throw new ApiError(403, 'Forbidden: Missing verified admin tenant context');
  }
  return adminContext.siteId;
}

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const siteId = resolveFeatureSiteId(request);
  const features =
    siteId !== undefined
      ? await contentService.getFeatures(siteId)
      : await contentService.getFeatures();
  return apiData(features);
});

export const PUT = withApiMiddleware(async (request: NextRequest) => {
  const siteId = resolveFeatureSiteId(request);
  const body = await parseJsonRequestBody<Record<string, unknown>>(request);
  const parseResult = UpdateFeaturesSchema.safeParse(body);
  if (!parseResult.success) {
    throw new ApiError(400, `Validation Error: ${formatZodError(parseResult.error)}`);
  }

  if (!body.features) {
    throw new ApiError(400, 'Features required');
  }

  if (siteId !== undefined) {
    await contentService.updateFeatures(parseResult.data.features, siteId);
  } else {
    await contentService.updateFeatures(parseResult.data.features);
  }
  return apiJson({ success: true });
});
