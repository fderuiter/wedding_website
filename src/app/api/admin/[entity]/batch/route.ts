import { NextRequest } from 'next/server';
import { getEntityService } from '@/features/admin';
import { apiData, apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import {
  AdminEntityBatchUpdateSchema,
  AdminEntityBatchDeleteSchema,
  formatZodError,
} from '@/utils/validation';

export async function handleBatchUpdate(
  request: NextRequest,
  context: { params: Promise<{ entity: string }> }
) {
  const { entity } = await context.params;
  const serviceData = await getEntityService(entity);
  if (!serviceData) throw new ApiError(404, 'Entity not found');

  const body = await parseJsonRequestBody(request);

  const parseResult = AdminEntityBatchUpdateSchema.safeParse(body);
  if (!parseResult.success) {
    throw new ApiError(400, `Validation Error: ${formatZodError(parseResult.error)}`);
  }

  const { ids, ...rest } = parseResult.data;
  const updateData =
    rest.payload && typeof rest.payload === 'object' && !Array.isArray(rest.payload)
      ? rest.payload
      : rest;

  try {
    const updatedRecords = await serviceData.service.updateBatch(ids, updateData);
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
    if (error instanceof ApiError) throw error;
    if (error?.message && error.message.startsWith('Validation Error:')) {
      throw new ApiError(400, error.message.replace('Validation Error: ', ''));
    }
    throw error;
  }
}

export const POST = withApiMiddleware(handleBatchUpdate);
export const PUT = withApiMiddleware(handleBatchUpdate);
export const PATCH = withApiMiddleware(handleBatchUpdate);

export const DELETE = withApiMiddleware(
  async (request: NextRequest, context: { params: Promise<{ entity: string }> }) => {
    const { entity } = await context.params;
    const serviceData = await getEntityService(entity);
    if (!serviceData) throw new ApiError(404, 'Entity not found');

    const body = await parseJsonRequestBody<{ ids?: unknown }>(request);

    if (!body || !Array.isArray(body.ids) || body.ids.length === 0) {
      throw new ApiError(400, 'At least one record identifier is required');
    }

    const parseResult = AdminEntityBatchDeleteSchema.safeParse(body);
    if (!parseResult.success) {
      throw new ApiError(400, parseResult.error.issues[0]?.message || 'Validation failed');
    }

    try {
      if (typeof serviceData.service.batchDelete === 'function') {
        const result = await serviceData.service.batchDelete(parseResult.data.ids);
        if (
          result &&
          typeof result === 'object' &&
          'success' in result &&
          typeof (result as { success?: unknown }).success === 'boolean'
        ) {
          return apiJson(result as { success: boolean }, { status: 200 });
        }
        return apiData(result, { status: 200 });
      }

      const results = await serviceData.service.deleteBatch(parseResult.data.ids);
      return apiJson({ success: true, count: results.length }, { status: 200 });
    } catch (error: any) {
      if (error instanceof ApiError) throw error;
      if (error.message && error.message.startsWith('Validation Error:')) {
        throw new ApiError(400, error.message.replace('Validation Error: ', ''));
      }
      throw error;
    }
  }
);
