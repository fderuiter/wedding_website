import { AdminEntityReorderSchema } from '@/utils/validation';
import { NextRequest } from 'next/server';
import { ADMIN_ENTITY_ORDER_BY_FIELDS, getEntityService } from '@/features/admin';
import { INVITATION_MAX_CATALOG_LIMIT } from '@/utils/invitationPagination';
import {
  buildAdminPaginationHeaders,
  parseAdminPaginationParams,
} from '@/utils/adminPagination';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { apiJson } from '@/utils/apiResponse';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';

export const GET = withApiMiddleware(async (request: NextRequest, context: { params: Promise<{ entity: string }> }) => {
  const { entity } = await context.params;
  const serviceData = await getEntityService(entity);
  if (!serviceData) throw new ApiError(404, 'Entity not found');

  const { searchParams } = new URL(request.url);
  const maxCatalogLimit = entity === 'invitation-codes' ? INVITATION_MAX_CATALOG_LIMIT : 100;

  const pagination = parseAdminPaginationParams(searchParams, {
    includeSkip: true,
    maxLimit: maxCatalogLimit,
  });
  if (!pagination.ok) {
    throw new ApiError(400, pagination.error);
  }
  const { limit, page, skip } = pagination;

  const cursor = searchParams.get('cursor')?.trim();
  const rawType = searchParams.get('type')?.trim();
  const typeFilter = entity === 'content-nodes' && rawType ? rawType : undefined;

  const rawOrderBy = searchParams.get('orderBy');
  let orderField = 'createdAt';
  if (rawOrderBy !== null) {
    const allowedOrderByFields =
      serviceData.allowedOrderByFields ??
      (ADMIN_ENTITY_ORDER_BY_FIELDS &&
      Object.prototype.hasOwnProperty.call(ADMIN_ENTITY_ORDER_BY_FIELDS, entity)
        ? ADMIN_ENTITY_ORDER_BY_FIELDS[entity]
        : undefined);
    if (rawOrderBy.trim() === '' || !allowedOrderByFields?.has(rawOrderBy)) {
      throw new ApiError(400, 'Invalid orderBy parameter');
    }
    orderField = rawOrderBy;
  }
  const orderDir = (searchParams.get('orderDir') || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';

  const queryArgs: any = {
    take: limit,
    orderBy: { [orderField]: orderDir },
  };

  if (typeFilter) {
    queryArgs.where = { type: typeFilter };
  }

  if (cursor) {
    queryArgs.cursor = { id: cursor };
    queryArgs.skip = skip !== undefined ? skip : 1;
  } else {
    queryArgs.skip = skip !== undefined ? skip : (page - 1) * limit;
  }

  const countArgs = typeFilter ? { where: { type: typeFilter } } : undefined;

  const [total, records] = await Promise.all([
    typeof serviceData.service?.count === 'function'
      ? (countArgs ? serviceData.service.count(countArgs) : serviceData.service.count())
      : Promise.resolve(0),
    serviceData.service.findMany(queryArgs),
  ]);

  const responseHeaders = buildAdminPaginationHeaders({
    total,
    page,
    limit,
    itemCount: records.length,
    lastItemId: records[records.length - 1]?.id,
  });

  return apiJson({ success: true, data: records }, { headers: responseHeaders });
});

export const POST = withApiMiddleware(async (request: NextRequest, context: { params: Promise<{ entity: string }> }) => {
  const { entity } = await context.params;
  const serviceData = await getEntityService(entity);
  if (!serviceData) throw new ApiError(404, 'Entity not found');

  const body = await parseJsonRequestBody(request);

  try {
    const newRecord = await serviceData.service.create(body);
    return apiJson({ success: true, data: newRecord }, { status: 201 });
  } catch (error: any) {
    if (error.message && error.message.startsWith('Validation Error:')) {
      throw new ApiError(400, error.message.replace('Validation Error: ', ''));
    }
    throw error;
  }
});

export const PUT = withApiMiddleware(async (request: NextRequest, context: { params: Promise<{ entity: string }> }) => {
  const { entity } = await context.params;
  const serviceData = await getEntityService(entity);
  if (!serviceData) throw new ApiError(404, 'Entity not found');

  const body = await parseJsonRequestBody<Record<string, any>>(request);
  
  if (body.action === 'reorder') {
    const parseResult = AdminEntityReorderSchema.safeParse(body);
    if (!parseResult.success) {
      throw new ApiError(400, 'Invalid reorder payload');
    }
    try {
      await serviceData.service.reorder(parseResult.data.orderedIds);
      return apiJson({ success: true });
    } catch (error: any) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(400, error.message || 'Failed to reorder items');
    }
  }
  throw new ApiError(400, 'Invalid action');
});
