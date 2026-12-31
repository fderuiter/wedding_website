import { AdminLoginSchema } from '@/utils/validation';
import { NextRequest } from 'next/server';
import { verifyPassword } from '@/utils/password';
import {
  setAdminAuthCookie,
  signAdminToken,
} from '@/core/auth/auth.server';
import { getSigningTenantSessionVersion } from '@/core/auth/sessionVersion.node';
import { resolveTenantClaimsForSigning } from '@/core/auth/tenantClaims.node';
import { env } from '@/env';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import { getAppConfig, isSetupCompleted } from '@/lib/config';

export const POST = withApiMiddleware(async (req: NextRequest) => {
  const body = await parseJsonRequestBody(req);
  const parseResult = AdminLoginSchema.safeParse(body);
  
  if (!parseResult.success) {
    throw new ApiError(400, parseResult.error.issues[0].message);
  }

  const { password } = parseResult.data;

  let requiresSetup = false;
  let resolvedConfig:
    | {
      id?: string;
      subdomain?: string | null;
      adminPasswordHash?: string | null;
      adminSessionVersion?: number;
    }
    | undefined;
  try {
    const config = await getAppConfig();
    resolvedConfig = config;
    requiresSetup = !isSetupCompleted(config);
  } catch {
    requiresSetup = false;
  }

  const adminPassword = env.ADMIN_PASSWORD || resolvedConfig?.adminPasswordHash || undefined;

  if (!adminPassword) {
    throw new ApiError(500, 'Admin password not set.');
  }

  const isMatch = await verifyPassword(password, adminPassword);

  if (!isMatch) {
    throw new ApiError(401, 'Invalid password.');
  }

  const tenantClaims = await resolveTenantClaimsForSigning(req, resolvedConfig);
  const sv = await getSigningTenantSessionVersion('admin', resolvedConfig ?? tenantClaims.siteId);
  const iat = Date.now();
  const exp = iat + 60 * 60 * 8 * 1000;
  const token = await signAdminToken({ isAdmin: true, sv, ...tenantClaims, iat, exp });

  const response = apiJson({ success: true, requiresSetup });
  setAdminAuthCookie(response, token, undefined, req);
  return response;
});
