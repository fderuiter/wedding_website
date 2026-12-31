import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import { SendThankYouEmailSchema, thankYouService } from '@/features/registry';
import { formatZodError } from '@/utils/validation';

export const POST = withApiMiddleware(
  async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { id } = await context.params;
    const body = await parseJsonRequestBody(req);

    const parseResult = SendThankYouEmailSchema.safeParse(body);
    if (!parseResult.success) {
      throw new ApiError(400, `Validation Error: ${formatZodError(parseResult.error)}`);
    }

    const result = await thankYouService.sendThankYouEmail(id, parseResult.data, 'Admin');
    return apiJson({
      success: true,
      ...result,
    });
  }
);
