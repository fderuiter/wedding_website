import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { subEventService } from '@/features/sub-events';

export const GET = withApiMiddleware(async () => {
  const summary = await subEventService.getRsvpSummary();
  return apiJson({
    success: true,
    data: summary,
  });
});
