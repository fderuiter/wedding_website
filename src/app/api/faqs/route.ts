import { NextRequest } from 'next/server';
import { apiData } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { logisticsService } from '@/features/logistics';

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const [adminAuth, guestAuth, inviteSession] = await Promise.all([
    isAdminRequest(request),
    isGuestRequest(request),
    getGuestInviteSession(request),
  ]);

  if (!adminAuth && !guestAuth && !inviteSession) {
    throw new ApiError(401, 'Unauthorized');
  }

  const faqs = await logisticsService.getVisibleGuestHelpFaqs();
  const response = apiData(faqs);
  response.headers.set('Cache-Control', 'private, max-age=300');
  response.headers.set('Vary', 'Cookie');
  return response;
});
