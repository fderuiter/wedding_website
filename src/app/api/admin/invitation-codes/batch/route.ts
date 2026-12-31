import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import {
  BatchImportInvitationCodesSchema,
  BatchDeleteInvitationCodesSchema,
  BatchUpdateInvitationTagsSchema,
  type BatchDeleteInvitationCodesDTO,
  type BatchUpdateInvitationTagsDTO,
  InvitationCodeAdminService,
} from '@/features/registry';
import { formatZodError } from '@/utils/validation';
import { handleBatchUpdate as handleEntityBatchUpdate } from '@/app/api/admin/[entity]/batch/route';

function handleValidationError(error: any): never {
  if (error instanceof ApiError) throw error;
  if (error?.message && error.message.includes('Validation Error:')) {
    throw new ApiError(400, error.message.replace('Validation Error: ', ''));
  }
  throw error;
}

function handleBatchUpdate(req: NextRequest) {
  return handleEntityBatchUpdate(req, {
    params: Promise.resolve({ entity: 'invitation-codes' }),
  });
}

const MAX_INVITATION_BATCH_BODY_BYTES = 10 * 1024 * 1024;

export const POST = withApiMiddleware(async (req: NextRequest) => {
  const bodyReq = typeof req.clone === 'function' ? req.clone() : req;
  let body: unknown;
  try {
    body = await parseJsonRequestBody<unknown>(
      bodyReq.headers
        ? bodyReq
        : {
          headers: req.headers,
          body: bodyReq.body,
          ...(typeof bodyReq.text === 'function' ? { text: () => bodyReq.text() } : {}),
          json: () => bodyReq.json(),
        },
      { maxBytes: MAX_INVITATION_BATCH_BODY_BYTES }
    );
  } catch (err: unknown) {
    if (bodyReq !== req && typeof req.body?.cancel === 'function') {
      await req.body.cancel().catch(() => undefined);
    }
    throw err;
  }

  if (
    body &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    'ids' in body &&
    'tags' in body &&
    'action' in body
  ) {
    const tagParseResult = BatchUpdateInvitationTagsSchema.safeParse(body);
    if (!tagParseResult.success) {
      throw new ApiError(400, `Validation Error: ${formatZodError(tagParseResult.error)}`);
    }

    const payload: BatchUpdateInvitationTagsDTO = tagParseResult.data;
    const service = new InvitationCodeAdminService();

    try {
      const updatedRecords = await service.batchUpdateTags(
        payload.ids,
        payload.tags,
        payload.action,
        'Admin'
      );
      return apiJson(
        {
          success: true,
          count: updatedRecords.length,
          updatedCount: updatedRecords.length,
          records: updatedRecords,
        },
        { status: 200 }
      );
    } catch (error: any) {
      handleValidationError(error);
    }
  }

  if (body && typeof body === 'object' && ('ids' in body || !('records' in body))) {
    return handleBatchUpdate(req);
  }

  const parseResult = BatchImportInvitationCodesSchema.safeParse(body);

  if (!parseResult.success) {
    throw new ApiError(400, `Validation Error: ${formatZodError(parseResult.error)}`);
  }

  const { records, collisionStrategy } = parseResult.data;
  const service = new InvitationCodeAdminService();

  try {
    const result = await service.importBatch(records, collisionStrategy, 'Admin');
    return apiJson(result, { status: 201 });
  } catch (error: any) {
    if (error?.message && error.message.includes('Duplicate invitation code')) {
      throw new ApiError(400, error.message);
    }
    handleValidationError(error);
  }
});

export const PUT = withApiMiddleware(handleBatchUpdate);
export const PATCH = withApiMiddleware(handleBatchUpdate);

export const DELETE = withApiMiddleware(async (req: NextRequest) => {
  const body = await parseJsonRequestBody(req);

  const parseResult = BatchDeleteInvitationCodesSchema.safeParse(body);

  if (!parseResult.success) {
    throw new ApiError(400, `Validation Error: ${formatZodError(parseResult.error)}`);
  }

  const payload: BatchDeleteInvitationCodesDTO = parseResult.data;
  const { ids } = payload;
  const service = new InvitationCodeAdminService();

  try {
    const result = await service.batchDelete(ids, 'Admin');
    return apiJson(result, { status: 200 });
  } catch (error: any) {
    handleValidationError(error);
  }
});
