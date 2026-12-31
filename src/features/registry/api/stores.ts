import { NextRequest } from 'next/server';
import { isAdminRequest } from '@/core/auth/auth.server';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { ApiError } from '@/utils/ApiError';
import { createValidatedRoute } from '@/utils/createValidatedRoute';
import { apiData } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ExternalRegistryCreateInputSchema } from '../schemas';
import { registryService } from '../service';

export const GET = withApiMiddleware(async (req?: NextRequest) => {
  const config = await getAppConfig();
  if (!isFeatureEnabled('registry', config.modules)) {
    throw new ApiError(404, "Feature 'registry' is disabled");
  }

  let searchParams: URLSearchParams;
  if (req && req.nextUrl && req.nextUrl.searchParams) {
    searchParams = req.nextUrl.searchParams;
  } else if (req && req.url) {
    try {
      searchParams = new URL(req.url).searchParams;
    } catch {
      searchParams = new URLSearchParams();
    }
  } else {
    searchParams = new URLSearchParams();
  }

  const requestedHidden = searchParams.get('includeHidden') === 'true';
  const requestedSample = searchParams.get('includeSample') === 'true';
  const isAdmin =
    requestedHidden || requestedSample ? await isAdminRequest(req) : false;
  const includeHidden = requestedHidden && isAdmin;
  const includeSample = requestedSample && isAdmin;

  const stores = await registryService.getExternalRegistries({
    includeHidden,
    includeSample,
  });
  return apiData({ stores });
});

export const POST = createValidatedRoute({
  schema: ExternalRegistryCreateInputSchema,
  handler: async (request: NextRequest, { body }) => {
    const config = await getAppConfig();
    if (!isFeatureEnabled('registry', config.modules)) {
      throw new ApiError(404, "Feature 'registry' is disabled");
    }

    const isAdmin = await isAdminRequest(request);
    if (!isAdmin) {
      throw new ApiError(401, 'Unauthorized');
    }

    const store = await registryService.createExternalRegistry(body, 'Admin');
    return apiData(
      { message: 'Store registry linked successfully', store },
      { status: 201 },
    );
  },
});
