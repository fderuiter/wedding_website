import { NextRequest } from 'next/server';
import { apiData, apiJson } from '@/utils/apiResponse';
import { withApiMiddleware, type ApiMiddlewareOptions } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import { formatZodError } from '@/utils/validation';
import { resolveRequestOrigin } from '@/utils/hostValidation';
import { getAdminTenantContext } from '@/lib/requestContext';
import { isMultisiteAuthEnabled } from '@/core/auth/tenantClaims';

type SafeParseResult<TData> =
  | { success: true; data: TData }
  | { success: false; error: Parameters<typeof formatZodError>[0] };

interface AdminBroadcastRouteConfig<TData, TResult> {
  parse: (_body: unknown) => SafeParseResult<TData>;
  handler: (_data: TData, _requestOrigin: string, _siteId: string) => Promise<TResult>;
  fallbackErrorMessage: string;
  middlewareOptions?: ApiMiddlewareOptions;
}

export function resolveVerifiedAdminSiteId(req: NextRequest): string {
  const adminContext = getAdminTenantContext(req);
  const siteId = adminContext?.siteId?.trim() || (isMultisiteAuthEnabled() ? null : 'global');
  if (!siteId) {
    throw new ApiError(403, 'Forbidden: Missing verified admin tenant context');
  }
  return siteId;
}

export function createAdminBroadcastRoute<TData, TResult>({
  parse,
  handler,
  fallbackErrorMessage,
  middlewareOptions,
}: AdminBroadcastRouteConfig<TData, TResult>) {
  return withApiMiddleware(async (req: NextRequest) => {
    const body = await parseJsonRequestBody(req);
    const parseResult = parse(body);

    if (!parseResult.success) {
      throw new ApiError(400, `Validation Error: ${formatZodError(parseResult.error)}`);
    }

    const siteId = resolveVerifiedAdminSiteId(req);

    const requestOrigin = resolveRequestOrigin(req);

    try {
      const result = await handler(parseResult.data, requestOrigin, siteId);
      if (
        result &&
        typeof result === 'object' &&
        'success' in result &&
        typeof (result as { success?: unknown }).success === 'boolean'
      ) {
        return apiJson(result as { success: boolean });
      }
      return apiData(result);
    } catch (error: unknown) {
      if (error instanceof ApiError) {
        throw error;
      }
      const errorMessage =
        typeof error === 'object' &&
        error !== null &&
        'message' in error &&
        typeof (error as { message?: unknown }).message === 'string'
          ? (error as { message: string }).message
          : '';
      throw new ApiError(500, errorMessage || fallbackErrorMessage);
    }
  }, middlewareOptions);
}
