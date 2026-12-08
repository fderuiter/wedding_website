import { NextRequest, NextResponse } from 'next/server';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const archiverPkg = require('archiver');
function getArchiver(format: string, options?: any) {
  if (typeof archiverPkg === 'function') {
    return archiverPkg(format, options);
  }
  if (archiverPkg && typeof archiverPkg.default === 'function') {
    return archiverPkg.default(format, options);
  }
  if (archiverPkg && typeof archiverPkg.create === 'function') {
    return archiverPkg.create(format, options);
  }
  if (archiverPkg && typeof archiverPkg.archiver === 'function') {
    return archiverPkg.archiver(format, options);
  }
  if (archiverPkg && archiverPkg.ZipArchive) {
    return new archiverPkg.ZipArchive(options);
  }
  throw new Error('Archiver factory function not found');
}
import path from 'path';
import fs from 'fs';
import { Readable } from 'node:stream';
import { prisma } from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import {
  getRequestMediaType,
  isJsonMediaType,
  UNSUPPORTED_JSON_MEDIA_TYPE_MESSAGE,
} from '@/utils/contentType';
import { validateMutatingRequestOrigin } from '@/utils/hostValidation';
import { safeFetch } from '@/utils/safeFetch';
import {
  MAX_REMOTE_EXPORT_BYTES,
  openBoundedReadableStream,
  openBoundedRemoteResponse,
  REMOTE_EXPORT_TIMEOUT_MS,
} from '@/utils/boundedStream';
import { PathContainmentError, resolveContainedExistingPath } from '@/utils/pathContainment';
import { getStorageProvider } from '@/utils/storage';
import { isAdminRequest } from '@/core/auth/auth.server';
import { MediaExportSchema } from '@/utils/validation';
import { escapeCsvCell } from '@/utils/csv';
import { isSafeMediaOrPhotoUrl } from '@/utils/validationPrimitives';

export interface ExportMediaItem {
  id?: string;
  url: string;
  title?: string;
  altText?: string;
  caption?: string;
  uploaderName?: string;
  originalFilename?: string;
  createdAt?: string;
}

interface ExportManifestRow {
  filename: string;
  caption: string | null;
  uploaderName: string | null;
  originalFilename: string | null;
  createdAt: string | null;
}

const MEDIA_EXPORT_SELECT = {
  id: true,
  url: true,
  altText: true,
  isSample: true,
  createdAt: true,
  weddingPartyMembers: { select: { id: true }, take: 1 },
  attractions: { select: { id: true }, take: 1 },
  registryItems: { select: { id: true }, take: 1 },
} as const;

const NODE_EXPORT_SELECT = {
  id: true,
  type: true,
  tags: true,
  data: true,
  createdAt: true,
} as const;

function toIsoTimestamp(val: unknown): string | undefined {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString();
  }
  if (typeof val === 'string' && val.trim()) {
    return val.trim();
  }
  return undefined;
}

function trimOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

function deriveOriginalFilenameFromUrl(rawUrl: string): string | undefined {
  if (!rawUrl || rawUrl.startsWith('data:')) return undefined;
  try {
    const pathname = new URL(rawUrl, 'http://localhost').pathname;
    const base = path.basename(pathname);
    return base && base !== '/' ? base : undefined;
  } catch {
    const base = path.basename(rawUrl);
    return base && base !== '/' ? base : undefined;
  }
}

function isEligiblePhotoNodeData(data: Record<string, any> | null | undefined): boolean {
  if (!data || typeof data !== 'object') return false;
  const status = typeof data.status === 'string' ? data.status.toUpperCase() : undefined;
  if (status === 'PENDING' || status === 'REJECTED') return false;
  if (data.isVisible === false || data.isVisible === 'false') return false;
  if (data.isSample === true || data.isSample === 'true') return false;
  return true;
}

function isMediaEntityBound(media: Record<string, any> | null | undefined): boolean {
  if (!media || typeof media !== 'object') return false;
  if (typeof media.isEntityBound === 'boolean') return media.isEntityBound;
  return (
    (Array.isArray(media.weddingPartyMembers) && media.weddingPartyMembers.length > 0) ||
    (Array.isArray(media.attractions) && media.attractions.length > 0) ||
    (Array.isArray(media.registryItems) && media.registryItems.length > 0)
  );
}

interface ExportSqlTables {
  contentNode: Prisma.Sql;
  media: Prisma.Sql;
  weddingPartyMember: Prisma.Sql;
  attraction: Prisma.Sql;
  registryItem: Prisma.Sql;
}

interface RawExportCatalogRow {
  sourcePriority: number;
  id: string;
  url: string;
  data: Record<string, unknown> | null;
  createdAt: Date | string | null;
  altText: string | null;
  linkedCreatedAt: Date | string | null;
}

interface RawCountRow {
  count: number;
}

interface RawMediaExportRow {
  id: string;
  url: string;
  altText: string | null;
  isSample: boolean;
  createdAt: Date | string;
  isEntityBound: boolean;
}

interface RawContentNodeExportRow {
  id: string;
  type: string;
  tags: string[];
  data: Record<string, unknown> | null;
  createdAt: Date | string;
}

function hasPrismaQueryRaw(): boolean {
  return typeof (prisma as { $queryRaw?: unknown }).$queryRaw === 'function';
}

function getExportSqlTables(): ExportSqlTables {
  return {
    contentNode: Prisma.raw(qualifyPostgresTable('ContentNode')),
    media: Prisma.raw(qualifyPostgresTable('Media')),
    weddingPartyMember: Prisma.raw(qualifyPostgresTable('WeddingPartyMember')),
    attraction: Prisma.raw(qualifyPostgresTable('Attraction')),
    registryItem: Prisma.raw(qualifyPostgresTable('RegistryItem')),
  };
}

function buildEligiblePhotoNodeDataSql(): Prisma.Sql {
  return Prisma.sql`(
    jsonb_typeof(cn."data") = 'object'
    AND COALESCE(
      NOT (
        jsonb_typeof(cn."data"->'status') = 'string'
        AND UPPER(cn."data"->>'status') IN ('PENDING', 'REJECTED')
      ),
      true
    )
    AND COALESCE(cn."data"->'isVisible' NOT IN ('false'::jsonb, '"false"'::jsonb), true)
    AND COALESCE(cn."data"->'isSample' NOT IN ('true'::jsonb, '"true"'::jsonb), true)
  )`;
}

function buildMediaNotEntityBoundSql(tables: ExportSqlTables): Prisma.Sql {
  return Prisma.sql`(
    NOT EXISTS (
      SELECT 1 FROM ${tables.weddingPartyMember} AS wpm WHERE wpm."photoId" = m."id"
    )
    AND NOT EXISTS (
      SELECT 1 FROM ${tables.attraction} AS a WHERE a."imageId" = m."id"
    )
    AND NOT EXISTS (
      SELECT 1 FROM ${tables.registryItem} AS ri WHERE ri."imageId" = m."id"
    )
  )`;
}

function buildNodeAllowedForMediaSql(tables: ExportSqlTables): Prisma.Sql {
  const notEntityBoundSql = buildMediaNotEntityBoundSql(tables);
  return Prisma.sql`(
    m."id" IS NULL
    OR (
      m."isSample" IS DISTINCT FROM true
      AND (
        COALESCE(cn."data"->'publishToGallery' = 'true'::jsonb, false)
        OR COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false)
        OR ${notEntityBoundSql}
      )
    )
  )`;
}

function buildUnfilteredExportCteSql(tables: ExportSqlTables): Prisma.Sql {
  const eligibleDataSql = buildEligiblePhotoNodeDataSql();
  const allowedForMediaSql = buildNodeAllowedForMediaSql(tables);
  const notEntityBoundSql = buildMediaNotEntityBoundSql(tables);

  return Prisma.sql`
    WITH
      "photo_eval" AS (
        SELECT
          cn."id",
          cn."data",
          cn."createdAt",
          CASE
            WHEN jsonb_typeof(cn."data"->'url') = 'string'
              THEN NULLIF(BTRIM(cn."data"->>'url'), '')
            ELSE NULL
          END AS "url",
          CASE
            WHEN jsonb_typeof(cn."data"->'mediaId') = 'string'
              THEN NULLIF(BTRIM(cn."data"->>'mediaId'), '')
            ELSE NULL
          END AS "mediaId",
          m."altText" AS "linkedAltText",
          m."createdAt" AS "linkedCreatedAt",
          (${eligibleDataSql} AND ${allowedForMediaSql}) AS "isEligible"
        FROM ${tables.contentNode} AS cn
        LEFT JOIN ${tables.media} AS m
          ON m."id" = (
            CASE
              WHEN jsonb_typeof(cn."data"->'mediaId') = 'string'
                THEN NULLIF(BTRIM(cn."data"->>'mediaId'), '')
              ELSE NULL
            END
          )
        WHERE cn."type" = ${'Photo'}
      ),
      "blocked_media_ids" AS (
        SELECT m."id" AS "mediaId"
        FROM ${tables.media} AS m
        WHERE m."isSample" = true
        UNION
        SELECT pe."mediaId"
        FROM "photo_eval" AS pe
        WHERE NOT pe."isEligible"
          AND pe."mediaId" IS NOT NULL
      ),
      "blocked_urls" AS (
        SELECT NULLIF(BTRIM(m."url"), '') AS "url"
        FROM ${tables.media} AS m
        WHERE m."isSample" = true
          AND NULLIF(BTRIM(m."url"), '') IS NOT NULL
        UNION
        SELECT pe."url"
        FROM "photo_eval" AS pe
        WHERE NOT pe."isEligible"
          AND pe."url" IS NOT NULL
      ),
      "eligible_nodes" AS (
        SELECT
          1 AS "sourcePriority",
          pe."id",
          pe."url",
          pe."data",
          pe."createdAt",
          pe."linkedAltText" AS "altText",
          pe."linkedCreatedAt"
        FROM "photo_eval" AS pe
        WHERE pe."isEligible"
          AND pe."url" IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM "blocked_urls" AS bu WHERE bu."url" = pe."url"
          )
      ),
      "eligible_media" AS (
        SELECT
          2 AS "sourcePriority",
          m."id",
          NULLIF(BTRIM(m."url"), '') AS "url",
          NULL::jsonb AS "data",
          m."createdAt",
          m."altText",
          NULL::timestamp(3) AS "linkedCreatedAt"
        FROM ${tables.media} AS m
        WHERE m."isSample" = false
          AND NULLIF(BTRIM(m."url"), '') IS NOT NULL
          AND ${notEntityBoundSql}
          AND NOT EXISTS (
            SELECT 1 FROM "blocked_media_ids" AS bmi WHERE bmi."mediaId" = m."id"
          )
          AND NOT EXISTS (
            SELECT 1 FROM "blocked_urls" AS bu WHERE bu."url" = NULLIF(BTRIM(m."url"), '')
          )
      ),
      "combined" AS (
        SELECT * FROM "eligible_nodes"
        UNION ALL
        SELECT * FROM "eligible_media"
      )
  `;
}

function buildTagExportCteSql(tables: ExportSqlTables, tag: string): Prisma.Sql {
  const eligibleDataSql = buildEligiblePhotoNodeDataSql();
  const allowedForMediaSql = buildNodeAllowedForMediaSql(tables);
  const notEntityBoundSql = buildMediaNotEntityBoundSql(tables);

  const legacyFallbackUnion =
    tag === 'guest-upload'
      ? Prisma.sql`
        UNION ALL
        SELECT
          2 AS "sourcePriority",
          m."id",
          NULLIF(BTRIM(m."url"), '') AS "url",
          NULL::jsonb AS "data",
          m."createdAt",
          m."altText",
          NULL::timestamp(3) AS "linkedCreatedAt"
        FROM ${tables.media} AS m
        WHERE NOT EXISTS (SELECT 1 FROM "tagged_nodes")
          AND m."isSample" = false
          AND NULLIF(BTRIM(m."url"), '') IS NOT NULL
          AND POSITION('/uploads/photos' IN m."url") > 0
          AND ${notEntityBoundSql}
      `
      : Prisma.empty;

  return Prisma.sql`
    WITH
      "tagged_nodes" AS (
        SELECT
          cn."id",
          cn."data",
          cn."createdAt",
          CASE
            WHEN jsonb_typeof(cn."data"->'url') = 'string'
              THEN NULLIF(BTRIM(cn."data"->>'url'), '')
            ELSE NULL
          END AS "url",
          CASE
            WHEN jsonb_typeof(cn."data"->'mediaId') = 'string'
              THEN NULLIF(BTRIM(cn."data"->>'mediaId'), '')
            ELSE NULL
          END AS "mediaId",
          m."altText" AS "linkedAltText",
          m."createdAt" AS "linkedCreatedAt",
          (${eligibleDataSql} AND ${allowedForMediaSql}) AS "isEligible"
        FROM ${tables.contentNode} AS cn
        LEFT JOIN ${tables.media} AS m
          ON m."id" = (
            CASE
              WHEN jsonb_typeof(cn."data"->'mediaId') = 'string'
                THEN NULLIF(BTRIM(cn."data"->>'mediaId'), '')
              ELSE NULL
            END
          )
        WHERE cn."type" = ${'Photo'}
          AND ${tag} = ANY(COALESCE(cn."tags", ARRAY[]::text[]))
      ),
      "blocked_urls" AS (
        SELECT tn."url"
        FROM "tagged_nodes" AS tn
        WHERE NOT tn."isEligible"
          AND tn."url" IS NOT NULL
      ),
      "eligible_nodes" AS (
        SELECT
          1 AS "sourcePriority",
          tn."id",
          tn."url",
          tn."data",
          tn."createdAt",
          tn."linkedAltText" AS "altText",
          tn."linkedCreatedAt"
        FROM "tagged_nodes" AS tn
        WHERE tn."isEligible"
          AND tn."url" IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM "blocked_urls" AS bu WHERE bu."url" = tn."url"
          )
      ),
      "combined" AS (
        SELECT * FROM "eligible_nodes"
        ${legacyFallbackUnion}
      )
  `;
}

function mapCatalogRowToExportItem(
  row: RawExportCatalogRow,
  isGuestUploadLegacyTag: boolean
): ExportMediaItem | null {
  if (row.sourcePriority === 1) {
    return buildItemFromNode(
      {
        id: row.id,
        data: row.data,
        createdAt: row.createdAt,
      },
      {
        altText: row.altText,
        createdAt: row.linkedCreatedAt,
      }
    );
  }

  if (isGuestUploadLegacyTag) {
    const url = trimOptionalString(row.url);
    if (!url) return null;
    const originalFilename = deriveOriginalFilenameFromUrl(url);
    const createdAt = toIsoTimestamp(row.createdAt);
    return {
      id: row.id,
      url,
      altText: row.altText || 'Guest Photo',
      ...(originalFilename ? { originalFilename } : {}),
      ...(createdAt ? { createdAt } : {}),
    };
  }

  return buildItemFromMedia({
    id: row.id,
    url: row.url,
    altText: row.altText,
    createdAt: row.createdAt,
  });
}

async function fetchMediaForExportByIds(ids: string[]): Promise<Record<string, any>[]> {
  if (ids.length === 0) return [];
  if (hasPrismaQueryRaw()) {
    const tables = getExportSqlTables();
    const rows = await prisma.$queryRaw<RawMediaExportRow[]>(Prisma.sql`
      SELECT
        m."id",
        m."url",
        m."altText",
        m."isSample",
        m."createdAt",
        (
          EXISTS (SELECT 1 FROM ${tables.weddingPartyMember} AS wpm WHERE wpm."photoId" = m."id")
          OR EXISTS (SELECT 1 FROM ${tables.attraction} AS a WHERE a."imageId" = m."id")
          OR EXISTS (SELECT 1 FROM ${tables.registryItem} AS ri WHERE ri."imageId" = m."id")
        ) AS "isEntityBound"
      FROM ${tables.media} AS m
      WHERE m."id" = ANY(${ids}::text[])
    `);
    return Array.isArray(rows) ? rows : [];
  }
  const rows = await prisma.media.findMany({
    where: { id: { in: ids } },
    select: MEDIA_EXPORT_SELECT,
  });
  return Array.isArray(rows) ? rows : [];
}

async function fetchMediaForExportByUrls(urls: string[]): Promise<Record<string, any>[]> {
  if (urls.length === 0) return [];
  if (hasPrismaQueryRaw()) {
    const tables = getExportSqlTables();
    const rows = await prisma.$queryRaw<RawMediaExportRow[]>(Prisma.sql`
      SELECT
        m."id",
        m."url",
        m."altText",
        m."isSample",
        m."createdAt",
        (
          EXISTS (SELECT 1 FROM ${tables.weddingPartyMember} AS wpm WHERE wpm."photoId" = m."id")
          OR EXISTS (SELECT 1 FROM ${tables.attraction} AS a WHERE a."imageId" = m."id")
          OR EXISTS (SELECT 1 FROM ${tables.registryItem} AS ri WHERE ri."imageId" = m."id")
        ) AS "isEntityBound"
      FROM ${tables.media} AS m
      WHERE m."url" = ANY(${urls}::text[])
    `);
    return Array.isArray(rows) ? rows : [];
  }
  const rows = await prisma.media.findMany({
    where: { url: { in: urls } },
    select: MEDIA_EXPORT_SELECT,
  });
  return Array.isArray(rows) ? rows : [];
}

async function fetchPhotoNodesByMediaIds(mediaIds: string[]): Promise<any[]> {
  if (mediaIds.length === 0) return [];
  if (hasPrismaQueryRaw()) {
    const tables = getExportSqlTables();
    const rows = await prisma.$queryRaw<RawContentNodeExportRow[]>(Prisma.sql`
      SELECT "id", "type", "tags", "data", "createdAt"
      FROM ${tables.contentNode}
      WHERE "type" = ${'Photo'}
        AND ("data"->>'mediaId') = ANY(${mediaIds}::text[])
    `);
    return Array.isArray(rows) ? rows : [];
  }
  const rows = await prisma.contentNode.findMany({
    where: {
      type: 'Photo',
      OR: mediaIds.map((mediaId) => ({
        data: { path: ['mediaId'], equals: mediaId },
      })),
    },
    select: NODE_EXPORT_SELECT,
  });
  return Array.isArray(rows) ? rows : [];
}

async function fetchPhotoNodesByUrls(urls: string[]): Promise<any[]> {
  if (urls.length === 0) return [];
  if (hasPrismaQueryRaw()) {
    const tables = getExportSqlTables();
    const rows = await prisma.$queryRaw<RawContentNodeExportRow[]>(Prisma.sql`
      SELECT "id", "type", "tags", "data", "createdAt"
      FROM ${tables.contentNode}
      WHERE "type" = ${'Photo'}
        AND ("data"->>'url') = ANY(${urls}::text[])
    `);
    return Array.isArray(rows) ? rows : [];
  }
  const rows = await prisma.contentNode.findMany({
    where: {
      type: 'Photo',
      OR: urls.map((u) => ({
        data: { path: ['url'], equals: u },
      })),
    },
    select: NODE_EXPORT_SELECT,
  });
  return Array.isArray(rows) ? rows : [];
}

function isNodeAllowedForMedia(
  node: { tags?: unknown; data?: Record<string, any> | null },
  media: Record<string, any> | undefined
): boolean {
  if (!media) return true;
  if (media.isSample === true) return false;
  if (!isMediaEntityBound(media)) return true;
  const tags = Array.isArray(node.tags) ? node.tags : [];
  const data = node.data || {};
  return data.publishToGallery === true || tags.includes('guest-upload');
}

function buildItemFromNode(
  node: { id: string; data?: Record<string, any> | null; createdAt?: unknown },
  linkedMedia?: Record<string, any>
): ExportMediaItem | null {
  const data = (node.data as Record<string, any> | null) || null;
  const url = trimOptionalString(data?.url);
  if (!url) return null;

  const caption = trimOptionalString(data?.caption);
  const uploaderName = trimOptionalString(data?.uploaderName);
  const originalFilename =
    trimOptionalString(data?.originalFilename) ?? deriveOriginalFilenameFromUrl(url);
  const title = trimOptionalString(data?.title) ?? trimOptionalString(data?.altText);
  const altText =
    trimOptionalString(data?.altText) ?? trimOptionalString(linkedMedia?.altText);
  const createdAt =
    toIsoTimestamp(node.createdAt) ??
    toIsoTimestamp(data?.createdAt) ??
    toIsoTimestamp(linkedMedia?.createdAt);

  return {
    id: node.id,
    url,
    ...(title ? { title } : {}),
    ...(altText ? { altText } : {}),
    ...(caption ? { caption } : {}),
    ...(uploaderName ? { uploaderName } : {}),
    ...(originalFilename ? { originalFilename } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
}

function buildItemFromMedia(
  media: Record<string, any>,
  linkedNode?: { id: string; data?: Record<string, any> | null; createdAt?: unknown }
): ExportMediaItem | null {
  const url = trimOptionalString(media.url);
  if (!url) return null;

  const nodeData = (linkedNode?.data as Record<string, any> | null) || null;
  const caption = trimOptionalString(nodeData?.caption);
  const uploaderName = trimOptionalString(nodeData?.uploaderName);
  const originalFilename =
    trimOptionalString(nodeData?.originalFilename) ?? deriveOriginalFilenameFromUrl(url);
  const title = trimOptionalString(nodeData?.title);
  const altText = trimOptionalString(media.altText) ?? trimOptionalString(nodeData?.altText);
  const createdAt =
    toIsoTimestamp(media.createdAt) ??
    toIsoTimestamp(linkedNode?.createdAt) ??
    toIsoTimestamp(nodeData?.createdAt);

  return {
    id: media.id,
    url,
    ...(title ? { title } : {}),
    ...(altText ? { altText } : {}),
    ...(caption ? { caption } : {}),
    ...(uploaderName ? { uploaderName } : {}),
    ...(originalFilename ? { originalFilename } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
}

function parseUrlInputList(rawUrls: unknown): string[] | undefined {
  if (Array.isArray(rawUrls)) {
    const cleaned = rawUrls.map((s) => String(s).trim()).filter(Boolean);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  if (typeof rawUrls === 'string') {
    const trimmed = rawUrls.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('data:')) return [trimmed];
    const cleaned = trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  return undefined;
}

export async function processExportRequest(
  ids?: string[],
  tag?: string,
  _category?: string,
  urls?: string[]
): Promise<ExportMediaItem[]> {
  const items: ExportMediaItem[] = [];
  const seenUrls = new Set<string>();

  const hasIds = Boolean(ids && ids.length > 0);
  const hasUrls = Boolean(urls && urls.length > 0);

  // Filter by explicit IDs and/or fallback URLs if provided
  if (hasIds || hasUrls) {
    const requestedIds = ids ?? [];
    const requestedUrls = [...(urls ?? [])];

    const [rawMediaList, rawContentNodeList] = hasIds
      ? await Promise.all([
        fetchMediaForExportByIds(requestedIds),
        prisma.contentNode.findMany({
          where: { id: { in: requestedIds } },
          select: NODE_EXPORT_SELECT,
        }),
      ])
      : [[], []];

    const mediaList: Record<string, any>[] = Array.isArray(rawMediaList) ? rawMediaList : [];
    const contentNodeList: any[] = Array.isArray(rawContentNodeList) ? rawContentNodeList : [];

    // Promote any unmatched URL-like entries in ids (legacy callers) to fallback URLs
    if (hasIds) {
      const matchedIdSet = new Set<string>([
        ...mediaList.map((m) => String(m.id)),
        ...contentNodeList.map((n) => String(n.id)),
      ]);
      for (const candidate of requestedIds) {
        if (
          !matchedIdSet.has(candidate) &&
          (candidate.startsWith('/') ||
            candidate.startsWith('http://') ||
            candidate.startsWith('https://'))
        ) {
          requestedUrls.push(candidate);
        }
      }
    }

    const mediaById = new Map<string, Record<string, any>>();
    for (const m of mediaList) {
      if (m?.id) mediaById.set(String(m.id), m);
    }

    // Fetch linked Photo ContentNodes for matched Media IDs to enforce moderation & enrich attribution
    const linkedNodesByMediaId = new Map<string, any[]>();
    for (const n of contentNodeList) {
      const mediaId = trimOptionalString(n?.data?.mediaId);
      if (mediaId) {
        const list = linkedNodesByMediaId.get(mediaId) ?? [];
        list.push(n);
        linkedNodesByMediaId.set(mediaId, list);
      }
    }

    const mediaIdsNeedingNodeCheck = mediaList
      .map((m) => String(m.id))
      .filter((id) => !linkedNodesByMediaId.has(id));

    if (mediaIdsNeedingNodeCheck.length > 0) {
      const extraLinkedNodes = await fetchPhotoNodesByMediaIds(mediaIdsNeedingNodeCheck);

      for (const n of extraLinkedNodes) {
        const mediaId = trimOptionalString((n.data as Record<string, any> | null)?.mediaId);
        if (mediaId) {
          const list = linkedNodesByMediaId.get(mediaId) ?? [];
          list.push(n);
          linkedNodesByMediaId.set(mediaId, list);
        }
      }
    }

    // Fetch linked Media rows for matched ContentNodes to enforce isSample & entity-binding rules
    const missingNodeMediaIds = Array.from(
      new Set(
        contentNodeList
          .map((n) => trimOptionalString(n?.data?.mediaId))
          .filter((mid): mid is string => Boolean(mid) && !mediaById.has(mid!))
      )
    );
    if (missingNodeMediaIds.length > 0) {
      const linkedMediaRows = await fetchMediaForExportByIds(missingNodeMediaIds);
      for (const lm of linkedMediaRows) {
        if (lm?.id) mediaById.set(String(lm.id), lm);
      }
    }

    for (const m of mediaList) {
      if (m.isSample === true) continue;
      const linkedNodes = linkedNodesByMediaId.get(String(m.id)) ?? [];
      if (linkedNodes.length > 0) {
        const eligibleNode = linkedNodes.find(
          (ln) =>
            (!ln.type || ln.type === 'Photo') &&
            isEligiblePhotoNodeData(ln.data) &&
            isNodeAllowedForMedia(ln, m)
        );
        if (!eligibleNode) continue;
        const built = buildItemFromMedia(m, eligibleNode);
        if (built && !seenUrls.has(built.url)) {
          seenUrls.add(built.url);
          items.push(built);
        }
      } else {
        if (isMediaEntityBound(m)) continue;
        const built = buildItemFromMedia(m);
        if (built && !seenUrls.has(built.url)) {
          seenUrls.add(built.url);
          items.push(built);
        }
      }
    }

    for (const n of contentNodeList) {
      if (n.type && n.type !== 'Photo') continue;
      const data = n.data as Record<string, any> | null;
      if (!isEligiblePhotoNodeData(data)) continue;
      const linkedMedia = data?.mediaId ? mediaById.get(String(data.mediaId)) : undefined;
      if (!isNodeAllowedForMedia(n, linkedMedia)) continue;
      const built = buildItemFromNode(n, linkedMedia);
      if (built && !seenUrls.has(built.url)) {
        seenUrls.add(built.url);
        items.push(built);
      }
    }

    if (requestedUrls.length > 0) {
      const unresolvedUrls = Array.from(
        new Set(requestedUrls.filter((u) => u && !seenUrls.has(u)))
      );
      if (unresolvedUrls.length > 0) {
        const [rawUrlMedia, rawUrlNodes] = await Promise.all([
          fetchMediaForExportByUrls(unresolvedUrls),
          fetchPhotoNodesByUrls(unresolvedUrls),
        ]);

        const urlMediaList: Record<string, any>[] = Array.isArray(rawUrlMedia) ? rawUrlMedia : [];
        const urlNodeList: any[] = Array.isArray(rawUrlNodes) ? rawUrlNodes : [];

        for (const m of urlMediaList) {
          if (m?.id) mediaById.set(String(m.id), m);
        }

        const extraUrlNodeMediaIds = Array.from(
          new Set(
            urlNodeList
              .map((n) => trimOptionalString(n?.data?.mediaId))
              .filter((mid): mid is string => Boolean(mid) && !mediaById.has(mid!))
          )
        );
        if (extraUrlNodeMediaIds.length > 0) {
          const extraMedia = await fetchMediaForExportByIds(extraUrlNodeMediaIds);
          for (const em of extraMedia) {
            if (em?.id) mediaById.set(String(em.id), em);
          }
        }

        const urlMediaMap = new Map<string, Record<string, any>>();
        for (const m of urlMediaList) {
          if (typeof m.url === 'string') urlMediaMap.set(m.url, m);
        }
        const urlNodesMap = new Map<string, any[]>();
        for (const n of urlNodeList) {
          const u = trimOptionalString(n?.data?.url);
          if (u) {
            const list = urlNodesMap.get(u) ?? [];
            list.push(n);
            urlNodesMap.set(u, list);
          }
        }

        for (const u of unresolvedUrls) {
          if (seenUrls.has(u)) continue;
          const matchingNodes = urlNodesMap.get(u) ?? [];
          const matchingMedia = urlMediaMap.get(u);

          if (matchingNodes.length > 0) {
            const eligibleNode = matchingNodes.find((n) => {
              if (n.type && n.type !== 'Photo') return false;
              if (!isEligiblePhotoNodeData(n.data)) return false;
              const lm = n.data?.mediaId
                ? mediaById.get(String(n.data.mediaId)) ?? matchingMedia
                : matchingMedia;
              return isNodeAllowedForMedia(n, lm);
            });
            if (!eligibleNode) continue;
            const lm = eligibleNode.data?.mediaId
              ? mediaById.get(String(eligibleNode.data.mediaId)) ?? matchingMedia
              : matchingMedia;
            const built = buildItemFromNode(eligibleNode, lm);
            if (built) {
              seenUrls.add(built.url);
              items.push(built);
            }
            continue;
          }

          if (matchingMedia) {
            if (matchingMedia.isSample === true || isMediaEntityBound(matchingMedia)) {
              continue;
            }
            const built = buildItemFromMedia(matchingMedia);
            if (built) {
              seenUrls.add(built.url);
              items.push(built);
            }
            continue;
          }

          // URL-only static/curated gallery selection with no blocking DB record
          if (
            isSafeMediaOrPhotoUrl(u) &&
            (u.startsWith('/') ||
              u.startsWith('http://') ||
              u.startsWith('https://') ||
              u.startsWith('data:image/'))
          ) {
            seenUrls.add(u);
            const originalFilename = deriveOriginalFilenameFromUrl(u);
            items.push({
              url: u,
              ...(originalFilename ? { originalFilename } : {}),
            });
          }
        }
      }
    }

    return items;
  }

  // Filter by tag if provided
  if (tag) {
    if (hasPrismaQueryRaw()) {
      const tables = getExportSqlTables();
      const cteSql = buildTagExportCteSql(tables, tag);
      const rows = await prisma.$queryRaw<RawExportCatalogRow[]>(Prisma.sql`
        ${cteSql}
        SELECT DISTINCT ON ("url")
          "sourcePriority",
          "id",
          "url",
          "data",
          "createdAt",
          "altText",
          "linkedCreatedAt"
        FROM "combined"
        ORDER BY "url", "sourcePriority" ASC, "createdAt" ASC, "id" ASC
      `);
      for (const row of Array.isArray(rows) ? rows : []) {
        const built = mapCatalogRowToExportItem(row, tag === 'guest-upload');
        if (built && !seenUrls.has(built.url)) {
          seenUrls.add(built.url);
          items.push(built);
        }
      }
      return items;
    }

    const rawNodes = await prisma.contentNode.findMany({
      where: {
        type: 'Photo',
        tags: { has: tag },
      },
      select: NODE_EXPORT_SELECT,
    });
    const nodes: any[] = Array.isArray(rawNodes) ? rawNodes : [];

    const blockedMediaIds = new Set<string>();
    const blockedUrls = new Set<string>();
    const candidateNodes: any[] = [];

    for (const n of nodes) {
      const data = n.data as Record<string, any> | null;
      if (!isEligiblePhotoNodeData(data)) {
        const mid = trimOptionalString(data?.mediaId);
        const u = trimOptionalString(data?.url);
        if (mid) blockedMediaIds.add(mid);
        if (u) blockedUrls.add(u);
        continue;
      }
      candidateNodes.push(n);
    }

    const linkedMediaIds = Array.from(
      new Set(
        candidateNodes
          .map((n) => trimOptionalString(n.data?.mediaId))
          .filter((mid): mid is string => Boolean(mid))
      )
    );
    const mediaById = new Map<string, Record<string, any>>();
    if (linkedMediaIds.length > 0) {
      const linkedMediaRows =
        (await prisma.media.findMany({
          where: { id: { in: linkedMediaIds } },
          select: MEDIA_EXPORT_SELECT,
        })) ?? [];
      for (const m of linkedMediaRows) {
        if (m?.id) mediaById.set(String(m.id), m);
      }
    }

    for (const n of candidateNodes) {
      const data = n.data as Record<string, any> | null;
      const linkedMedia = data?.mediaId ? mediaById.get(String(data.mediaId)) : undefined;
      if (!isNodeAllowedForMedia(n, linkedMedia)) {
        const mid = trimOptionalString(data?.mediaId);
        const u = trimOptionalString(data?.url);
        if (mid) blockedMediaIds.add(mid);
        if (u) blockedUrls.add(u);
        continue;
      }
      const built = buildItemFromNode(n, linkedMedia);
      if (built && !seenUrls.has(built.url) && !blockedUrls.has(built.url)) {
        seenUrls.add(built.url);
        items.push(built);
      }
    }

    // Legacy fallback for orphan guest-upload Media rows with no blocking ContentNode
    if (items.length === 0 && tag === 'guest-upload' && nodes.length === 0) {
      const allMedia =
        (await prisma.media.findMany({
          where: {
            isSample: false,
            weddingPartyMembers: { none: {} },
            attractions: { none: {} },
            registryItems: { none: {} },
          },
          select: MEDIA_EXPORT_SELECT,
        })) ?? [];
      for (const m of allMedia) {
        if (
          m.isSample !== true &&
          !isMediaEntityBound(m) &&
          m.url &&
          m.url.includes('/uploads/photos') &&
          !blockedMediaIds.has(String(m.id)) &&
          !blockedUrls.has(m.url) &&
          !seenUrls.has(m.url)
        ) {
          seenUrls.add(m.url);
          items.push({
            id: m.id,
            url: m.url,
            altText: m.altText || 'Guest Photo',
            ...(deriveOriginalFilenameFromUrl(m.url)
              ? { originalFilename: deriveOriginalFilenameFromUrl(m.url) }
              : {}),
            ...(toIsoTimestamp(m.createdAt) ? { createdAt: toIsoTimestamp(m.createdAt) } : {}),
          });
        }
      }
    }

    return items;
  }

  // Otherwise export all approved, visible, non-sample, non-entity-bound photos from ContentNodes and Media
  if (hasPrismaQueryRaw()) {
    const tables = getExportSqlTables();
    const cteSql = buildUnfilteredExportCteSql(tables);
    const rows = await prisma.$queryRaw<RawExportCatalogRow[]>(Prisma.sql`
      ${cteSql}
      SELECT DISTINCT ON ("url")
        "sourcePriority",
        "id",
        "url",
        "data",
        "createdAt",
        "altText",
        "linkedCreatedAt"
      FROM "combined"
      ORDER BY "url", "sourcePriority" ASC, "createdAt" ASC, "id" ASC
    `);
    for (const row of Array.isArray(rows) ? rows : []) {
      const built = mapCatalogRowToExportItem(row, false);
      if (built && !seenUrls.has(built.url)) {
        seenUrls.add(built.url);
        items.push(built);
      }
    }
    return items;
  }

  const [rawNodes, rawMediaRecords] = await Promise.all([
    prisma.contentNode.findMany({
      where: { type: 'Photo' },
      select: NODE_EXPORT_SELECT,
    }),
    prisma.media.findMany({
      select: MEDIA_EXPORT_SELECT,
    }),
  ]);

  const nodes: any[] = Array.isArray(rawNodes) ? rawNodes : [];
  const mediaRecords: Record<string, any>[] = Array.isArray(rawMediaRecords) ? rawMediaRecords : [];

  const mediaById = new Map<string, Record<string, any>>();
  const blockedMediaIds = new Set<string>();
  const blockedUrls = new Set<string>();

  for (const m of mediaRecords) {
    if (m?.id) mediaById.set(String(m.id), m);
    if (m?.isSample === true) {
      if (m.id) blockedMediaIds.add(String(m.id));
      if (typeof m.url === 'string' && m.url) blockedUrls.add(m.url);
    }
  }

  for (const n of nodes) {
    const data = n.data as Record<string, any> | null;
    if (!isEligiblePhotoNodeData(data)) {
      const mid = trimOptionalString(data?.mediaId);
      const u = trimOptionalString(data?.url);
      if (mid) blockedMediaIds.add(mid);
      if (u) blockedUrls.add(u);
    }
  }

  for (const n of nodes) {
    const data = n.data as Record<string, any> | null;
    if (!isEligiblePhotoNodeData(data)) continue;
    const linkedMedia = data?.mediaId ? mediaById.get(String(data.mediaId)) : undefined;
    if (!isNodeAllowedForMedia(n, linkedMedia)) {
      const mid = trimOptionalString(data?.mediaId);
      const u = trimOptionalString(data?.url);
      if (mid) blockedMediaIds.add(mid);
      if (u) blockedUrls.add(u);
      continue;
    }
    const built = buildItemFromNode(n, linkedMedia);
    if (built && !seenUrls.has(built.url) && !blockedUrls.has(built.url)) {
      seenUrls.add(built.url);
      items.push(built);
    }
  }

  for (const m of mediaRecords) {
    if (m.isSample === true) continue;
    if (isMediaEntityBound(m)) continue;
    if (blockedMediaIds.has(String(m.id))) continue;
    if (!m.url || blockedUrls.has(m.url) || seenUrls.has(m.url)) continue;

    const built = buildItemFromMedia(m);
    if (built) {
      seenUrls.add(built.url);
      items.push(built);
    }
  }

  return items;
}

async function countExportRequestItems(
  ids?: string[],
  tag?: string,
  category?: string,
  urls?: string[]
): Promise<number> {
  const hasIds = Boolean(ids && ids.length > 0);
  const hasUrls = Boolean(urls && urls.length > 0);

  if (!hasPrismaQueryRaw() || hasIds || hasUrls) {
    const items = await processExportRequest(ids, tag, category, urls);
    return items.length;
  }

  const tables = getExportSqlTables();
  const cteSql = tag
    ? buildTagExportCteSql(tables, tag)
    : buildUnfilteredExportCteSql(tables);

  const rows = await prisma.$queryRaw<RawCountRow[]>(Prisma.sql`
    ${cteSql}
    SELECT COUNT(DISTINCT "url")::int AS "count"
    FROM "combined"
  `);

  const count = Array.isArray(rows) && rows.length > 0 ? Number(rows[0]?.count ?? 0) : 0;
  return Number.isFinite(count) ? count : 0;
}

const STORED_IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.avif',
  '.heic',
  '.heif',
]);

function shouldStoreEntry(entryName: string): boolean {
  return STORED_IMAGE_EXTENSIONS.has(path.extname(entryName).toLowerCase());
}

function isTruthyPreflight(rawPreflight: unknown): boolean {
  if (typeof rawPreflight === 'boolean') return rawPreflight;
  if (typeof rawPreflight === 'string') {
    const normalized = rawPreflight.trim().toLowerCase();
    return normalized === 'true' || normalized === '1';
  }
  return false;
}

function sanitizeExportFilename(rawFilename?: string): string {
  if (!rawFilename || typeof rawFilename !== 'string') {
    return 'wedding-photos.zip';
  }
  const baseSegment = rawFilename.trim().split(/[\\/]/).pop() ?? '';
  const withoutZip = baseSegment.replace(/\.zip$/i, '');
  const cleaned = withoutZip
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/\.+/g, '.')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 100);
  if (!cleaned) {
    return 'wedding-photos.zip';
  }
  return `${cleaned}.zip`;
}

function validatePostExportOrigin(req: NextRequest): void {
  const violation = validateMutatingRequestOrigin(req);
  if (violation) {
    throw new ApiError(403, 'Cross-origin export request blocked');
  }
}

type ArchiveBatchEntry =
  | { type: 'file'; filePath: string; name: string; stats: fs.Stats }
  | { type: 'buffer'; buffer: Buffer; name: string }
  | { type: 'stream'; stream: Readable; name: string };

async function handleExport(req: NextRequest) {
  if (!(await isAdminRequest(req))) {
    throw new ApiError(401, 'Unauthorized');
  }
  const config = await getAppConfig();
  if (!isFeatureEnabled('gallery', config.modules)) {
    throw new ApiError(404, "Feature 'gallery' is disabled");
  }

  let ids: string[] | undefined;
  let urls: string[] | undefined;
  let tag: string | undefined;
  let category: string | undefined;
  let rawFilename: string | undefined;
  let preflight = false;

  if (req.method === 'POST') {
    validatePostExportOrigin(req);
    const mediaType = getRequestMediaType(req);
    const isFormUrlEncoded = mediaType === 'application/x-www-form-urlencoded';
    if (mediaType !== null && !isFormUrlEncoded && !isJsonMediaType(mediaType)) {
      throw new ApiError(415, UNSUPPORTED_JSON_MEDIA_TYPE_MESSAGE);
    }

    let rawEmptyOrNonJson = false;
    try {
      let body: unknown;
      if (isFormUrlEncoded) {
        const fallbackBody = (req as unknown as { body?: unknown }).body;
        const rawText =
          typeof req.text === 'function'
            ? await req.text()
            : typeof fallbackBody === 'string'
              ? fallbackBody
              : '';
        const formParams = new URLSearchParams(rawText);
        const rawIds = formParams.getAll('ids');
        const rawUrls = formParams.getAll('urls');
        body = {
          ...(rawIds.length > 0 ? { ids: rawIds.length === 1 ? rawIds[0] : rawIds } : {}),
          ...(rawUrls.length > 0 ? { urls: rawUrls.length === 1 ? rawUrls[0] : rawUrls } : {}),
          ...(formParams.get('tag') ? { tag: formParams.get('tag') ?? undefined } : {}),
          ...(formParams.get('category') ? { category: formParams.get('category') ?? undefined } : {}),
          ...(formParams.get('filename') ? { filename: formParams.get('filename') ?? undefined } : {}),
          ...(formParams.get('preflight') ? { preflight: formParams.get('preflight') ?? undefined } : {}),
        };
      } else if (mediaType === null) {
        const reader = typeof req.clone === 'function' ? req.clone() : req;
        const rawText = typeof reader.text === 'function' ? await reader.text() : '';
        if (rawText && rawText.trim()) {
          rawEmptyOrNonJson = true;
        }
        body = {};
      } else {
        body = await req.json();
      }

      if (!rawEmptyOrNonJson) {
        const parsed = MediaExportSchema.safeParse(body);
        if (parsed.success) {
          const data = parsed.data;
          if (Array.isArray(data.ids)) {
            ids = data.ids.map((s) => String(s).trim()).filter(Boolean);
          } else if (typeof data.ids === 'string') {
            const trimmedIds = data.ids.trim();
            ids = trimmedIds.startsWith('data:')
              ? [trimmedIds]
              : trimmedIds
                .split(',')
                .map((s: string) => s.trim())
                .filter(Boolean);
          }
          urls = parseUrlInputList(data.urls);
          if (typeof data.tag === 'string' && data.tag.trim()) tag = data.tag.trim();
          if (typeof data.category === 'string' && data.category.trim()) category = data.category.trim();
          if (typeof data.filename === 'string') rawFilename = data.filename;
          preflight = isTruthyPreflight(data.preflight);
        }
      }
    } catch {
      // Body parsing failed or empty
    }
    if (rawEmptyOrNonJson) {
      throw new ApiError(415, UNSUPPORTED_JSON_MEDIA_TYPE_MESSAGE);
    }
  } else {
    const { searchParams } = req.nextUrl;
    const idsParam = searchParams.get('ids');
    if (idsParam) {
      ids = idsParam.split(',').map((s) => s.trim()).filter(Boolean);
    }
    const urlsAll = searchParams.getAll('urls');
    if (urlsAll.length > 1) {
      urls = urlsAll.map((s) => s.trim()).filter(Boolean);
    } else if (urlsAll.length === 1) {
      urls = parseUrlInputList(urlsAll[0]);
    }
    const tagParam = searchParams.get('tag');
    if (tagParam) tag = tagParam.trim();

    const catParam = searchParams.get('category');
    if (catParam) category = catParam.trim();

    const filenameParam = searchParams.get('filename');
    if (filenameParam) rawFilename = filenameParam;

    const preflightParam = searchParams.get('preflight');
    if (preflightParam) preflight = isTruthyPreflight(preflightParam);
  }

  const exportFilename = sanitizeExportFilename(rawFilename);

  if (preflight) {
    const count = await countExportRequestItems(ids, tag, category, urls);
    if (count === 0) {
      throw new ApiError(404, 'No media items found matching export criteria');
    }
    return NextResponse.json({
      ready: true,
      count,
      filename: exportFilename,
    });
  }

  const items = await processExportRequest(ids, tag, category, urls);

  if (items.length === 0) {
    throw new ApiError(404, 'No media items found matching export criteria');
  }

  const archive = getArchiver('zip', { zlib: { level: 5 }, highWaterMark: 64 * 1024 });
  const exportAbortController = new AbortController();
  const requestSignal = (req as { signal?: AbortSignal }).signal;

  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let streamClosed = false;
  let pullWaiters: Array<() => void> = [];

  const notifyPullWaiters = () => {
    const waiters = pullWaiters;
    pullWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  };

  const abortExport = () => {
    streamClosed = true;
    if (!exportAbortController.signal.aborted) {
      exportAbortController.abort();
    }
    if (typeof archive.abort === 'function') {
      archive.abort();
    }
    if (typeof archive.destroy === 'function') {
      archive.destroy();
    }
    notifyPullWaiters();
  };

  if (requestSignal) {
    if (requestSignal.aborted) {
      abortExport();
    } else {
      requestSignal.addEventListener('abort', abortExport, { once: true });
    }
  }

  if (typeof archive.pause === 'function') {
    archive.pause();
  }

  const webStream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        streamController = controller;
        archive.on('data', (chunk: Buffer) => {
          if (streamClosed || exportAbortController.signal.aborted) {
            return;
          }
          controller.enqueue(new Uint8Array(chunk));
          if (
            controller.desiredSize !== null &&
            controller.desiredSize <= 0 &&
            typeof archive.pause === 'function'
          ) {
            archive.pause();
          }
        });
        archive.on('end', () => {
          if (!streamClosed) {
            streamClosed = true;
            controller.close();
          }
          notifyPullWaiters();
        });
        archive.on('error', (err: unknown) => {
          if (!streamClosed && !exportAbortController.signal.aborted) {
            streamClosed = true;
            controller.error(err);
          }
          notifyPullWaiters();
        });
      },
      pull() {
        if (!streamClosed && !exportAbortController.signal.aborted) {
          if (typeof archive.resume === 'function') {
            archive.resume();
          }
        }
        notifyPullWaiters();
      },
      cancel() {
        abortExport();
      },
    },
    { highWaterMark: 1 }
  );

  const waitForBatchDrain = (expectedEntries: number): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (expectedEntries === 0 || streamClosed || exportAbortController.signal.aborted) {
        resolve();
        return;
      }

      let processed = 0;

      const cleanup = () => {
        archive.off('entry', onEntry);
        archive.off('error', onError);
        exportAbortController.signal.removeEventListener('abort', onAbort);
      };

      const checkCompleted = () => {
        if (streamClosed || exportAbortController.signal.aborted) {
          cleanup();
          resolve();
          return;
        }
        if (processed >= expectedEntries) {
          const isBackpressured =
            (streamController !== null &&
              streamController.desiredSize !== null &&
              streamController.desiredSize <= 0) ||
            (typeof archive.isPaused === 'function' && archive.isPaused());

          if (isBackpressured) {
            pullWaiters.push(() => {
              cleanup();
              resolve();
            });
            return;
          }
          cleanup();
          resolve();
        }
      };

      const onEntry = () => {
        processed++;
        checkCompleted();
      };

      const onError = (err: unknown) => {
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        cleanup();
        resolve();
      };

      archive.on('entry', onEntry);
      archive.on('error', onError);
      exportAbortController.signal.addEventListener('abort', onAbort, { once: true });
    });

  const CONCURRENCY_LIMIT = 8;

  (async () => {
    const usedNames = new Set<string>(['manifest.json', 'manifest.csv']);

    const mediaTasks = items
      .map((item, index) => {
        if (!item.url) return null;

        const rawTitle =
          item.caption || item.title || item.altText || `photo_${index + 1}`;

        let urlPath = '';
        if (!item.url.startsWith('data:')) {
          try {
            urlPath = new URL(item.url, 'http://localhost').pathname;
          } catch {
            urlPath = item.url;
          }
        }

        let ext = path.extname(urlPath) || '.jpg';
        if (!ext || ext.length > 5 || ext.includes('?')) ext = '.jpg';

        let cleanBase = path
          .basename(rawTitle, path.extname(rawTitle))
          .replace(/[^a-zA-Z0-9_\-]/g, '_')
          .replace(/^_+|_+$/g, '');

        if (!cleanBase) cleanBase = `photo_${index + 1}`;

        const cleanUploader = item.uploaderName
          ? item.uploaderName
            .replace(/[^a-zA-Z0-9_\-]/g, '_')
            .replace(/^_+|_+$/g, '')
          : '';

        if (
          cleanUploader &&
          !cleanBase.toLowerCase().includes(cleanUploader.toLowerCase())
        ) {
          cleanBase = `${cleanBase}_by_${cleanUploader}`;
        }

        let filename = `${cleanBase}${ext}`;
        let counter = 1;
        while (usedNames.has(filename)) {
          filename = `${cleanBase}_${counter}${ext}`;
          counter++;
        }
        usedNames.add(filename);

        return { item, filename };
      })
      .filter((task): task is { item: ExportMediaItem; filename: string } => task !== null);

    const manifestRows: ExportManifestRow[] = mediaTasks.map(({ item, filename }) => ({
      filename,
      caption: item.caption ?? null,
      uploaderName: item.uploaderName ?? null,
      originalFilename: item.originalFilename ?? deriveOriginalFilenameFromUrl(item.url) ?? null,
      createdAt: item.createdAt ?? null,
    }));

    const publicRoot = path.resolve(process.cwd(), 'public');
    let canonicalPublicRootPromise: Promise<string | undefined> | null = null;
    const getCanonicalPublicRoot = (): Promise<string | undefined> => {
      if (!canonicalPublicRootPromise) {
        canonicalPublicRootPromise = fs.promises
          .realpath(publicRoot)
          .catch(() => undefined);
      }
      return canonicalPublicRootPromise;
    };

    for (let i = 0; i < mediaTasks.length; i += CONCURRENCY_LIMIT) {
      if (exportAbortController.signal.aborted || streamClosed) {
        break;
      }

      const batch = mediaTasks.slice(i, i + CONCURRENCY_LIMIT);
      const midStreamNotices: Array<{ name: string; message: string }> = [];
      const batchResults = await Promise.all(
        batch.map(async ({ item, filename }): Promise<ArchiveBatchEntry[]> => {
          if (exportAbortController.signal.aborted || streamClosed) {
            return [];
          }

          try {
            if (item.url.startsWith('data:')) {
              const base64Marker = ';base64,';
              const markerIndex = item.url.indexOf(base64Marker, 5);
              if (markerIndex > 5) {
                const mediaTypeHeader = item.url.slice(5, markerIndex);
                const payloadStart = markerIndex + base64Marker.length;
                const payloadLength = item.url.length - payloadStart;
                if (
                  !mediaTypeHeader.includes(';') &&
                  !mediaTypeHeader.includes('\n') &&
                  !mediaTypeHeader.includes('\r') &&
                  payloadLength > 0
                ) {
                  const estimatedBytes = Math.floor((payloadLength * 3) / 4);
                  if (estimatedBytes > MAX_REMOTE_EXPORT_BYTES) {
                    return [
                      {
                        type: 'buffer',
                        buffer: Buffer.from(
                          `Fetch error: Data URL exceeded maximum size of ${MAX_REMOTE_EXPORT_BYTES} bytes`
                        ),
                        name: `error_${filename}.txt`,
                      },
                    ];
                  }
                  const payload = item.url.slice(payloadStart);
                  if (!payload.includes('\n') && !payload.includes('\r')) {
                    const buffer = Buffer.from(payload, 'base64');
                    return [{ type: 'buffer', buffer, name: filename }];
                  }
                }
              }
              return [];
            }

            if (item.url.startsWith('http://') || item.url.startsWith('https://')) {
              const remoteResult = await openBoundedRemoteResponse(
                (signal) => safeFetch(item.url, { signal }),
                {
                  maxBytes: MAX_REMOTE_EXPORT_BYTES,
                  timeoutMs: REMOTE_EXPORT_TIMEOUT_MS,
                  parentSignal: exportAbortController.signal,
                  isCancelled: () => exportAbortController.signal.aborted || streamClosed,
                  onMidStreamError: (detail) => {
                    midStreamNotices.push({
                      name: `error_${filename}.txt`,
                      message: `Fetch error: ${detail}`,
                    });
                  },
                }
              );

              if (remoteResult.status === 'cancelled') {
                return [];
              }
              if (remoteResult.status === 'http-error') {
                return [
                  {
                    type: 'buffer',
                    buffer: Buffer.from(
                      `Failed to download resource: HTTP ${remoteResult.httpStatus}`
                    ),
                    name: `error_${filename}.txt`,
                  },
                ];
              }
              if (remoteResult.status === 'error') {
                return [
                  {
                    type: 'buffer',
                    buffer: Buffer.from(`Fetch error: ${remoteResult.message}`),
                    name: `error_${filename}.txt`,
                  },
                ];
              }
              if (remoteResult.status === 'empty') {
                return [{ type: 'buffer', buffer: Buffer.alloc(0), name: filename }];
              }
              return [{ type: 'stream', stream: remoteResult.stream, name: filename }];
            }

            try {
              const canonicalPublicRoot = await getCanonicalPublicRoot();
              const target = await resolveContainedExistingPath(item.url, {
                baseDir: publicRoot,
                containmentRoot: publicRoot,
                canonicalRoot: canonicalPublicRoot,
              });

              if (!target.exists) {
                if (
                  Boolean(process.env.S3_BUCKET?.trim()) &&
                  (target.cleanKey.startsWith('uploads/') || item.url.startsWith('/uploads/'))
                ) {
                  const providerAsset = await getStorageProvider().openReadStream(target.cleanKey);
                  if (providerAsset?.stream) {
                    const boundedS3Stream = openBoundedReadableStream(providerAsset.stream, {
                      maxBytes: MAX_REMOTE_EXPORT_BYTES,
                      timeoutMs: REMOTE_EXPORT_TIMEOUT_MS,
                      parentSignal: exportAbortController.signal,
                      onMidStreamError: (detail) => {
                        midStreamNotices.push({
                          name: `error_${filename}.txt`,
                          message: `Storage stream error: ${detail}`,
                        });
                      },
                    });
                    return [{ type: 'stream', stream: boundedS3Stream, name: filename }];
                  }
                }
                return [
                  {
                    type: 'buffer',
                    buffer: Buffer.from(`Local asset file not found at ${target.cleanKey}`),
                    name: `missing_${filename}.txt`,
                  },
                ];
              }

              const stat = await fs.promises.stat(target.realPath);
              if (!stat.isFile()) {
                return [
                  {
                    type: 'buffer',
                    buffer: Buffer.from(`Local asset file not found at ${target.cleanKey}`),
                    name: `missing_${filename}.txt`,
                  },
                ];
              }

              return [{ type: 'file', filePath: target.realPath, name: filename, stats: stat }];
            } catch (fsErr: unknown) {
              if (fsErr instanceof PathContainmentError) {
                return [
                  {
                    type: 'buffer',
                    buffer: Buffer.from('Path traversal attempt detected'),
                    name: `error_${filename}.txt`,
                  },
                ];
              }
              const code =
                fsErr && typeof fsErr === 'object' && 'code' in fsErr
                  ? (fsErr as { code?: string }).code
                  : undefined;
              if (code === 'ENOENT') {
                return [
                  {
                    type: 'buffer',
                    buffer: Buffer.from(`Local asset file not found at ${item.url}`),
                    name: `missing_${filename}.txt`,
                  },
                ];
              }
              return [
                {
                  type: 'buffer',
                  buffer: Buffer.from(
                    `Local asset access error: ${fsErr instanceof Error ? fsErr.message : String(fsErr)}`
                  ),
                  name: `error_${filename}.txt`,
                },
              ];
            }
          } catch (err) {
            if (!exportAbortController.signal.aborted && !streamClosed) {
              const safeUrlLabel =
                item.url.length > 200 ? `${item.url.slice(0, 64)}...[truncated]` : item.url;
              console.error(`Error archiving media ${safeUrlLabel}:`, err);
            }
            return [];
          }
        })
      );

      if (exportAbortController.signal.aborted || streamClosed) {
        break;
      }

      const flattenedEntries = batchResults.flat();
      const drainPromise = waitForBatchDrain(flattenedEntries.length);

      for (const entry of flattenedEntries) {
        const store = shouldStoreEntry(entry.name);
        if (entry.type === 'file') {
          archive.file(entry.filePath, {
            name: entry.name,
            stats: entry.stats,
            store,
          });
        } else if (entry.type === 'stream') {
          archive.append(entry.stream, {
            name: entry.name,
            store,
          });
        } else {
          archive.append(entry.buffer, {
            name: entry.name,
            store,
          });
        }
      }

      await drainPromise;

      if (midStreamNotices.length > 0 && !exportAbortController.signal.aborted && !streamClosed) {
        const noticeDrainPromise = waitForBatchDrain(midStreamNotices.length);
        for (const notice of midStreamNotices) {
          archive.append(Buffer.from(notice.message), {
            name: notice.name,
            store: false,
          });
        }
        await noticeDrainPromise;
      }
    }

    if (!exportAbortController.signal.aborted && !streamClosed) {
      const manifestJsonPayload = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          count: manifestRows.length,
          totalPhotos: manifestRows.length,
          photos: manifestRows,
        },
        null,
        2
      );
      const csvHeaders = [
        'filename',
        'caption',
        'uploaderName',
        'originalFilename',
        'createdAt',
      ];
      const manifestCsvPayload =
        [
          csvHeaders.map(escapeCsvCell).join(','),
          ...manifestRows.map((row) =>
            [
              row.filename,
              row.caption ?? '',
              row.uploaderName ?? '',
              row.originalFilename ?? '',
              row.createdAt ?? '',
            ]
              .map(escapeCsvCell)
              .join(',')
          ),
        ].join('\n') + '\n';

      const manifestDrainPromise = waitForBatchDrain(2);
      archive.append(Buffer.from(manifestJsonPayload, 'utf8'), {
        name: 'manifest.json',
        store: false,
      });
      archive.append(Buffer.from(manifestCsvPayload, 'utf8'), {
        name: 'manifest.csv',
        store: false,
      });
      await manifestDrainPromise;
    }

    if (!exportAbortController.signal.aborted && !streamClosed) {
      await archive.finalize();
    }
  })().catch((err: unknown) => {
    if (!exportAbortController.signal.aborted && !streamClosed) {
      console.error('Fatal error building ZIP archive:', err);
      archive.destroy(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return new NextResponse(webStream, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${exportFilename || 'wedding-photos.zip'}"`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    },
  });
}

export const GET = withApiMiddleware(handleExport);
export const POST = withApiMiddleware(handleExport);
