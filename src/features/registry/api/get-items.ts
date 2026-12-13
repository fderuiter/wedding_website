import { NextResponse, NextRequest } from 'next/server';
import { registryService } from '../service';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { isAdminRequest } from '@/core/auth/auth.server';
import { maskRegistryItem, sanitizeRegistryItems } from '../lib/masking';
import { projectGuestRegistryItems } from '../lib/groupGiftingProjection';
import { RegistryQuerySchema, type RegistryQueryParams } from '../schemas';
import type { PaginatedRegistryItems, RegistryItem } from '../types';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { ApiError } from '@/utils/ApiError';

export function formatRegistryItemsForViewer(
  result: PaginatedRegistryItems,
  options: {
    isAdmin: boolean;
    groupGiftingEnabled: boolean;
    fallbackLimit: number;
  }
): PaginatedRegistryItems | RegistryItem[] {
  const { isAdmin, groupGiftingEnabled, fallbackLimit } = options;

  if (isAdmin) {
    return {
      ...result,
      items: sanitizeRegistryItems(result.items),
    };
  }

  if (result && Array.isArray(result.items)) {
    const projectedItems = projectGuestRegistryItems(result.items, groupGiftingEnabled);
    const removedCount = result.items.length - projectedItems.length;
    const adjustedTotal =
      typeof result.total === 'number'
        ? Math.max(projectedItems.length, result.total - removedCount)
        : projectedItems.length;
    const effectiveLimit =
      typeof result.limit === 'number' && result.limit > 0 ? result.limit : fallbackLimit;
    return {
      ...result,
      items: projectedItems.map(maskRegistryItem),
      total: adjustedTotal,
      totalPages: Math.ceil(adjustedTotal / effectiveLimit),
    };
  }

  const rawResult: unknown = result;
  if (Array.isArray(rawResult)) {
    return projectGuestRegistryItems(rawResult, groupGiftingEnabled).map(maskRegistryItem);
  }

  return result;
}

export const GET = withApiMiddleware(async (req?: NextRequest) => {
  const [config, isAdmin] = await Promise.all([
    getAppConfig(),
    isAdminRequest(req),
  ]);
  if (!isFeatureEnabled('registry', config.modules)) {
    throw new ApiError(404, "Feature 'registry' is disabled");
  }

  let searchParams: URLSearchParams;
  if (req && req.nextUrl && req.nextUrl.searchParams) {
    searchParams = req.nextUrl.searchParams;
  } else if (req && req.url) {
    try {
      searchParams = new URL(req.url).searchParams;
    } catch {
      searchParams = new URLSearchParams();
    }
  } else {
    searchParams = new URLSearchParams();
  }

  const rawPage = searchParams.get('page');
  const rawLimit = searchParams.get('limit') || searchParams.get('pageSize');
  const category = searchParams.get('category') || undefined;
  const rawMinPrice = searchParams.get('minPrice');
  const rawMaxPrice = searchParams.get('maxPrice');
  const sortBy = searchParams.get('sortBy') || searchParams.get('sort') || undefined;
  const rawMode = searchParams.get('mode');

  const queryPayload: Record<string, any> = {};
  if (rawPage !== null) queryPayload.page = rawPage;
  if (rawLimit !== null) queryPayload.limit = rawLimit;
  if (category !== undefined) queryPayload.category = category;
  if (rawMinPrice !== null) queryPayload.minPrice = rawMinPrice;
  if (rawMaxPrice !== null) queryPayload.maxPrice = rawMaxPrice;
  if (sortBy !== undefined) queryPayload.sortBy = sortBy;
  if (rawMode !== null) queryPayload.mode = rawMode;

  const parseResult = RegistryQuerySchema.safeParse(queryPayload);
  if (!parseResult.success) {
    const errorDetails = parseResult.error.issues.map(i => i.message).join(', ');
    throw new ApiError(400, `Invalid query parameters: ${errorDetails}`);
  }

  const queryParams: RegistryQueryParams = parseResult.data;
  const { page, limit, category: filterCategory, minPrice, maxPrice, sortBy: parsedSortBy, mode } = queryParams;

  const groupGiftingEnabled = isFeatureEnabled('groupGifting', config.modules);

  if (mode === 'lookup') {
    const lookupResult = await registryService.getItemLookups({
      page,
      limit,
      category: filterCategory,
      minPrice,
      maxPrice,
      sortBy: parsedSortBy,
      excludeGroupGiftingRestricted: !isAdmin && !groupGiftingEnabled,
    });
    return NextResponse.json(lookupResult);
  }

  const result = await registryService.getAllItems({
    page,
    limit,
    category: filterCategory,
    minPrice,
    maxPrice,
    sortBy: parsedSortBy,
    includeContributors: isAdmin,
  });

  return NextResponse.json(
    formatRegistryItemsForViewer(result, {
      isAdmin,
      groupGiftingEnabled,
      fallbackLimit: limit,
    })
  );
});

