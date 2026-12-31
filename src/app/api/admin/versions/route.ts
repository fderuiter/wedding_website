import { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import { isMultisiteEnabled, toPublicAppConfig } from '@/lib/config';
import { getAdminTenantContext } from '@/lib/requestContext';
import { ApiError } from '@/utils/ApiError';
import { PublicAppConfigSchema } from '@/features/content';
import {
  extractSnapshotSummaryLabel,
  isAppConfigFeatureDelta,
  isSnapshotRestorable,
  maskSnapshotEmail,
  shouldIncludeSnapshotData,
  toSnapshotSummaryData,
} from '@/utils/versionSnapshots';
import { apiData } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';

function sanitizeSnapshotData(data: any, entityType?: string): any {
  if (!data || typeof data !== 'object' || data instanceof Date) {
    return data;
  }

  if (Array.isArray(data)) {
    return data.map((item) => sanitizeSnapshotData(item, entityType));
  }

  let result = { ...data };

  if (entityType === 'AppConfig') {
    if (isAppConfigFeatureDelta(result)) {
      const parsedFeatures = PublicAppConfigSchema.shape.features.safeParse(result.current);
      result = {
        features: parsedFeatures.success ? parsedFeatures.data : result.current,
      };
    } else {
      const rawFeatures = result.features;
      result = toPublicAppConfig(result);
      if (rawFeatures !== undefined) {
        const parsedFeatures = PublicAppConfigSchema.shape.features.safeParse(rawFeatures);
        result = {
          ...result,
          features: parsedFeatures.success ? parsedFeatures.data : rawFeatures,
        };
      }
    }
  }

  const nestedEntityType = entityType === 'AppConfig' ? undefined : entityType;

  for (const key of Object.keys(result)) {
    const val = result[key];
    const lowerKey = key.toLowerCase();

    if (lowerKey.includes('email') && typeof val === 'string' && val.length > 0) {
      result[key] = maskSnapshotEmail(val);
    } else if (
      (lowerKey === 'ssn' ||
        lowerKey === 'phone' ||
        lowerKey === 'phonenumber' ||
        lowerKey === 'shippingphone') &&
      typeof val === 'string' &&
      val.length > 0
    ) {
      result[key] = '[REDACTED]';
    } else if (val && typeof val === 'object') {
      result[key] = sanitizeSnapshotData(val, nestedEntityType);
    }
  }

  return result;
}

interface SnapshotSummarySqlRow {
  id: string;
  entityType: string;
  entityId: string;
  author: string;
  createdAt: Date | string;
  isDeleted: boolean;
  rawSummaryLabel?: string | null;
}

async function queryVersionSummaries(
  where: { entityType?: string; entityId?: string; OR?: Array<Record<string, unknown>> },
  take: number,
  skip: number,
  tenantAppConfigSiteId?: string
): Promise<Array<Record<string, any>>> {
  const rawQuery = (prisma as { $queryRaw?: typeof prisma.$queryRaw }).$queryRaw;
  if (typeof rawQuery === 'function') {
    const conditions: Prisma.Sql[] = [];
    if (where.entityType) {
      conditions.push(Prisma.sql`"entityType" = ${where.entityType}`);
    }
    if (where.entityId) {
      conditions.push(Prisma.sql`"entityId" = ${where.entityId}`);
    }
    if (tenantAppConfigSiteId) {
      conditions.push(
        Prisma.sql`("entityType" <> 'AppConfig' OR "entityId" = ${tenantAppConfigSiteId})`
      );
    }
    const whereSql =
      conditions.length > 0
        ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`
        : Prisma.empty;
    const snapshotVersionTable = Prisma.raw(qualifyPostgresTable('SnapshotVersion'));
    const rawRows = await prisma.$queryRaw<SnapshotSummarySqlRow[]>(Prisma.sql`
      SELECT
        "id",
        "entityType",
        "entityId",
        "author",
        ("createdAt" AT TIME ZONE 'UTC') AS "createdAt",
        CASE
          WHEN jsonb_typeof("data") = 'object' AND ("data" -> 'deleted') = 'true'::jsonb
          THEN true
          ELSE false
        END AS "isDeleted",
        CASE
          WHEN jsonb_typeof("data") = 'object' THEN COALESCE(
            NULLIF(BTRIM("data" -> 'previous' ->> 'name'), ''),
            NULLIF(BTRIM("data" ->> 'name'), ''),
            NULLIF(BTRIM("data" -> 'previous' ->> 'title'), ''),
            NULLIF(BTRIM("data" ->> 'title'), ''),
            NULLIF(BTRIM("data" -> 'previous' -> 'data' ->> 'title'), ''),
            NULLIF(BTRIM("data" -> 'data' ->> 'title'), ''),
            NULLIF(BTRIM("data" -> 'previous' -> 'data' ->> 'question'), ''),
            NULLIF(BTRIM("data" -> 'data' ->> 'question'), ''),
            NULLIF(BTRIM("data" -> 'previous' -> 'data' ->> 'caption'), ''),
            NULLIF(BTRIM("data" -> 'data' ->> 'caption'), ''),
            NULLIF(BTRIM("data" -> 'previous' ->> 'guestName'), ''),
            NULLIF(BTRIM("data" ->> 'guestName'), ''),
            NULLIF(BTRIM("data" -> 'previous' ->> 'householdName'), ''),
            NULLIF(BTRIM("data" ->> 'householdName'), ''),
            NULLIF(BTRIM("data" -> 'previous' ->> 'code'), ''),
            NULLIF(BTRIM("data" ->> 'code'), ''),
            NULLIF(BTRIM("data" ->> 'venueName'), ''),
            NULLIF(BTRIM("data" ->> 'heroTitle'), ''),
            NULLIF(BTRIM("data" ->> 'subject'), ''),
            NULLIF(BTRIM("data" ->> 'altText'), ''),
            NULLIF(BTRIM("data" ->> 'action'), '')
          )
          ELSE NULL
        END AS "rawSummaryLabel"
      FROM ${snapshotVersionTable}
      ${whereSql}
      ORDER BY "createdAt" DESC
      LIMIT ${take}
      OFFSET ${skip}
    `);
    if (Array.isArray(rawRows)) {
      return rawRows.map((row) => ({
        id: row.id,
        entityType: row.entityType,
        entityId: row.entityId,
        author: row.author,
        createdAt:
          row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
        restorable: isSnapshotRestorable(row.entityType, row.entityId),
        summaryLabel: extractSnapshotSummaryLabel(
          row.entityType,
          row.entityId,
          null,
          row.rawSummaryLabel
        ),
        data: row.isDeleted === true ? { deleted: true } : {},
      }));
    }
  }

  const versions = await prisma.snapshotVersion.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take,
    skip,
  });

  return versions.map((v) => ({
    id: v.id,
    entityType: v.entityType,
    entityId: v.entityId,
    author: v.author,
    createdAt: v.createdAt,
    restorable: isSnapshotRestorable(v.entityType, v.entityId),
    summaryLabel: extractSnapshotSummaryLabel(v.entityType, v.entityId, v.data),
    data: toSnapshotSummaryData(v.data),
  }));
}

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const url = new URL(request.url);
  const entityType = url.searchParams.get('entityType');
  const entityId = url.searchParams.get('entityId');
  const rawIncludeData = url.searchParams.get('includeData');

  const rawPage = url.searchParams.get('page');
  const rawLimit = url.searchParams.get('limit');

  let page = 1;
  if (rawPage !== null && rawPage !== '') {
    const parsedPage = parseInt(rawPage, 10);
    if (!isNaN(parsedPage) && parsedPage >= 1) {
      page = parsedPage;
    }
  }

  let limit = 50;
  if (rawLimit !== null && rawLimit !== '') {
    const parsedLimit = parseInt(rawLimit, 10);
    if (!isNaN(parsedLimit) && parsedLimit >= 1) {
      limit = Math.min(parsedLimit, 100);
    }
  }

  const skip = (page - 1) * limit;
  const take = limit;

  const normalizedEntityType = entityType?.trim() || null;
  const normalizedEntityId = entityId?.trim() || null;
  const includeData = shouldIncludeSnapshotData(rawIncludeData, normalizedEntityId);

  const multisite = isMultisiteEnabled();
  const adminContext = getAdminTenantContext(request);
  if (multisite && !adminContext) {
    throw new ApiError(403, 'Forbidden: Missing verified admin tenant context');
  }
  const isTenantAdmin = Boolean(multisite && adminContext && !adminContext.isGlobalAdmin);

  const where: any = {};
  if (normalizedEntityType) where.entityType = normalizedEntityType;
  if (normalizedEntityId) where.entityId = normalizedEntityId;

  let tenantAppConfigSiteId: string | undefined;
  if (isTenantAdmin && adminContext) {
    if (normalizedEntityType === 'AppConfig') {
      if (normalizedEntityId && normalizedEntityId !== adminContext.siteId) {
        throw new ApiError(
          403,
          'Forbidden: Cannot view AppConfig version history for another tenant'
        );
      }
      where.entityId = adminContext.siteId;
    } else if (!normalizedEntityType) {
      tenantAppConfigSiteId = adminContext.siteId;
      where.OR = [
        { entityType: { not: 'AppConfig' } },
        { entityType: 'AppConfig', entityId: adminContext.siteId },
      ];
    }
  }

  let total = 0;
  let items: Array<Record<string, any>> = [];

  if (includeData) {
    const [count, versions] = await Promise.all([
      prisma.snapshotVersion.count({ where }),
      prisma.snapshotVersion.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take,
        skip,
      }),
    ]);
    total = count;
    items = versions.map((v) => ({
      ...v,
      restorable: isSnapshotRestorable(v.entityType, v.entityId),
      summaryLabel: extractSnapshotSummaryLabel(v.entityType, v.entityId, v.data),
      data: sanitizeSnapshotData(v.data, v.entityType),
    }));
  } else {
    const [count, summaryVersions] = await Promise.all([
      prisma.snapshotVersion.count({ where }),
      queryVersionSummaries(where, take, skip, tenantAppConfigSiteId),
    ]);
    total = count;
    items = summaryVersions;
  }

  const totalPages = limit > 0 ? Math.ceil(total / limit) : 0;

  return apiData({
    items,
    pagination: {
      total,
      totalCount: total,
      page,
      currentPage: page,
      limit,
      pageSize: limit,
      totalPages,
      isPaginated: true,
    },
  });
});
