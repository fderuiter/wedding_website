import { NextRequest, NextResponse } from 'next/server';
import { getVerifiedAdminSession, setAdminAuthCookie } from '@/core/auth/auth.server';
import { incrementTenantSessionVersion } from '@/core/auth/sessionVersion.node';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { AdminLogoutSchema } from '@/utils/validation';

export const POST = withApiMiddleware(async (req?: NextRequest) => {
  AdminLogoutSchema.safeParse({});
  const adminSession = await getVerifiedAdminSession(req);
  if (adminSession) {
    await incrementTenantSessionVersion('admin', {
      siteId: adminSession.siteId,
      subdomain: adminSession.subdomain,
    });
  }
  const response = NextResponse.json({ success: true });
  setAdminAuthCookie(response, '', 0, req);
  return response;
});
