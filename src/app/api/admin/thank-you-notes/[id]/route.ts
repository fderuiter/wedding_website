import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import { UpdateThankYouNoteSchema, thankYouService } from '@/features/registry';
import { formatZodError } from '@/utils/validation';

export const PATCH = withApiMiddleware(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const body = await parseJsonRequestBody(req);

  const parseResult = UpdateThankYouNoteSchema.safeParse(body);
  if (!parseResult.success) {
    throw new ApiError(400, `Validation Error: ${formatZodError(parseResult.error)}`);
  }

  const updated = await thankYouService.updateThankYouNote(id, parseResult.data, 'Admin');
  return apiJson({
    success: true,
    ...updated,
  });
});
