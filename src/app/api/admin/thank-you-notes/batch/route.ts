import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import { BatchUpdateThankYouNotesSchema, thankYouService } from '@/features/registry';
import { formatZodError } from '@/utils/validation';

export const POST = withApiMiddleware(async (req: NextRequest) => {
  const body = await parseJsonRequestBody(req);

  const parseResult = BatchUpdateThankYouNotesSchema.safeParse(body);
  if (!parseResult.success) {
    throw new ApiError(400, `Validation Error: ${formatZodError(parseResult.error)}`);
  }

  const { ids, status, thankYouSentAt, thankYouNote } = parseResult.data;
  const updatedRecords = await thankYouService.batchUpdateThankYouNotes(
    ids,
    status,
    { thankYouSentAt, thankYouNote },
    'Admin'
  );

  return apiJson({
    success: true,
    updatedCount: updatedRecords.length,
    records: updatedRecords,
  });
});
