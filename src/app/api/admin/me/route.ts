import { NextRequest } from 'next/server';
import { isAdminRequest } from '@/core/auth/auth.server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';

export const GET = withApiMiddleware(async (req: NextRequest) => {
  const isAdmin = await isAdminRequest(req);
  return apiJson({ success: true, isAdmin });
});
