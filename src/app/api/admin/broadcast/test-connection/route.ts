import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import { formatZodError } from '@/utils/validation';
import { TestConnectionSchema, MultiChannelMessagingProvider } from '@/features/broadcast';
import { getAppConfig } from '@/lib/config';
import { getAdminTenantContext } from '@/lib/requestContext';
import { isMultisiteAuthEnabled } from '@/core/auth/tenantClaims';

export const POST = withApiMiddleware(async (req: NextRequest) => {
  const body = await parseJsonRequestBody(req);
  const parseResult = TestConnectionSchema.safeParse(body);

  if (!parseResult.success) {
    throw new ApiError(400, `Validation Error: ${formatZodError(parseResult.error)}`);
  }

  const adminContext = getAdminTenantContext(req);
  const siteId = adminContext?.siteId ?? (isMultisiteAuthEnabled() ? null : 'global');
  if (!siteId) {
    throw new ApiError(403, 'Forbidden: Missing verified admin tenant context');
  }

  const config = await getAppConfig(siteId);
  const provider = new MultiChannelMessagingProvider(config);

  const result = await provider.testConnection(parseResult.data);
  return apiJson(result);
});
