import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import type {
  ActivePublicPhotoSnapshot,
  IContentRepository,
  PendingPhotosOptions,
  PaginatedPendingPhotosResult,
  GetNodesByTypeOptions,
  GetPublicPhotosOptions,
} from './types';
import {
  PHOTOS_MAX_PAGE_LIMIT,
  decodePhotoCursor,
  type PhotoCategoryCounts,
} from '@/utils/photoPagination';
import { ContentNodeSchema, PhotoNodeSchema, PhotoDataSchema, AppConfigSchema, ContentNodeDTO, AppConfigDTO } from './schemas';
import { executeInTransaction } from '@/lib/transaction';
import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import { buildArchetypeSeedData } from '@/lib/sampleData/builder';
import { isStaticExportBuild } from '@/lib/staticExport';
import {
  clearUploadAccessCache,
  extractAssetUrlFromNodeData,
  invalidateUploadAccessCacheForUrls,
} from '@/lib/uploadAccessCache';
import { invalidateAppConfigCache } from '@/lib/appConfigCache';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';
import { ApiError } from '@/utils/ApiError';
import {
  buildApprovedPhotoNodeData,
  formatGuestPhotoFallbackLabel,
  normalizeRawRecordDates,
  type PhotoMetadataOverrides,
} from '@/utils/photoMetadata';

function isMultisiteEnabled(): boolean {
  return process.env.MULTISITE_ENABLED === 'true' || process.env.MULTISITE_ENABLED === '1';
}

const StoredLegacyPhotoNodeSchema = PhotoNodeSchema.extend({
  data: PhotoDataSchema.extend({
    url: z.string().optional(),
  }),
});

function parseStoredPhotoNode(node: unknown): ContentNodeDTO {
  const normalized =
    node && typeof node === 'object'
      ? normalizeRawRecordDates(node as Record<string, any>)
      : node;
  const parsed = PhotoNodeSchema.safeParse(normalized);
  if (parsed.success) {
    return parsed.data;
  }
  return StoredLegacyPhotoNodeSchema.parse(normalized);
}

function parseStoredContentNode(node: unknown): ContentNodeDTO {
  if (node && typeof node === 'object' && (node as { type?: unknown }).type === 'Photo') {
    return parseStoredPhotoNode(node);
  }
  const parsed = ContentNodeSchema.safeParse(node);
  if (parsed.success) {
    return parsed.data;
  }
  throw parsed.error;
}

export class ContentRepository implements IContentRepository {
  constructor(public client: any = prisma) {}

  async getPendingPhotos(options: PendingPhotosOptions = {}): Promise<PaginatedPendingPhotosResult> {
    let page = Math.floor(Number(options.page));
    if (isNaN(page) || page < 1) {
      page = 1;
    }

    let limit = Math.floor(Number(options.limit));
    if (isNaN(limit) || limit < 1) {
      limit = 50;
    }
    if (limit > 100) {
      limit = 100;
    }

    const skip = (page - 1) * limit;
    const take = limit;

    if (isStaticExportBuild()) {
      const seedPending = buildArchetypeSeedData('classic').pendingPhotos.map((n) =>
        parseStoredPhotoNode(n)
      );
      const total = seedPending.length;
      const totalPages = total > 0 ? Math.ceil(total / limit) : 0;
      const resolvedPage = total > 0 ? Math.min(page, totalPages) : 1;
      const resolvedSkip = (resolvedPage - 1) * limit;
      const photos = seedPending.slice(resolvedSkip, resolvedSkip + take);
      return {
        photos,
        total,
        page: resolvedPage,
        limit,
        totalPages,
      };
    }

    const where: any = {
      type: 'Photo',
      OR: [
        {
          data: {
            path: ['status'],
            equals: 'PENDING',
          },
        },
        {
          tags: {
            has: 'guest-upload',
          },
          data: {
            path: ['isVisible'],
            equals: false,
          },
          OR: [
            { data: { path: ['status'], equals: Prisma.DbNull } },
            { data: { path: ['status'], equals: Prisma.AnyNull } },
          ],
        },
      ],
    };

    const [total, initialNodes] = await Promise.all([
      this.client.contentNode.count({ where }),
      this.client.contentNode.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
    ]);

    const totalPages = total > 0 ? Math.ceil(total / limit) : 0;
    let resolvedPage = total > 0 ? page : 1;
    let nodes = initialNodes;

    if (total > 0 && page > totalPages) {
      resolvedPage = totalPages;
      nodes = await this.client.contentNode.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (resolvedPage - 1) * limit,
        take,
      });
    }

    const photos = nodes.map((n: any) => parseStoredPhotoNode(n));

    return {
      photos,
      total,
      page: resolvedPage,
      limit,
      totalPages,
    };
  }

  async getFeatures(configIdOrSubdomain?: string) {
    if (isStaticExportBuild()) {
      const parsed = AppConfigSchema.parse(buildArchetypeSeedData('classic').config);
      return parsed.features || [];
    }

    const multisite = isMultisiteEnabled();
    const normalizedTarget = configIdOrSubdomain?.trim();
    if (multisite && !normalizedTarget) {
      throw new ApiError(403, 'Forbidden: Explicit tenant siteId is required in multi-site mode');
    }

    const target = multisite ? normalizedTarget! : 'global';
    let config = await this.client.appConfig.findUnique({ where: { id: target } });
    if (!config && multisite) {
      config = await this.client.appConfig.findUnique({ where: { subdomain: target } });
    }
    if (!config) return [];
    
    const parsed = AppConfigSchema.parse(config);
    return parsed.features || [];
  }

  async updateFeatures(features: any[], author: string = 'System', configIdOrSubdomain?: string): Promise<AppConfigDTO> {
    const multisite = isMultisiteEnabled();
    const normalizedTarget = configIdOrSubdomain?.trim();
    if (multisite && !normalizedTarget) {
      throw new ApiError(403, 'Forbidden: Explicit tenant siteId is required in multi-site mode');
    }

    const targetKey = multisite ? normalizedTarget! : 'global';
    const updatedConfig = await executeInTransaction(this.client, async (tx) => {
      let config = await tx.appConfig.findUnique({ where: { id: targetKey } });
      if (!config && multisite) {
        config = await tx.appConfig.findUnique({ where: { subdomain: targetKey } });
      }
      if (multisite && !config) {
        throw new ApiError(404, `Configuration profile ${targetKey} not found`);
      }
      const targetId = config ? config.id : 'global';
      const previous = await tx.appConfig.findUnique({ where: { id: targetId } });
      const updated = await tx.appConfig.update({
        where: { id: targetId },
        data: { features }
      });
      await createAuditSnapshot('AppConfig', targetId, { previous: previous?.features || [], current: updated.features }, author, tx);
      return AppConfigSchema.parse(updated);
    });
    invalidateAppConfigCache({
      id: updatedConfig.id,
      subdomain: updatedConfig.subdomain,
      previousSubdomain: targetKey !== updatedConfig.id ? targetKey : null,
    });
    return updatedConfig;
  }

  async getNodesByType(type: string, options?: GetNodesByTypeOptions): Promise<ContentNodeDTO[]> {
    if (isStaticExportBuild()) {
      let filtered = buildArchetypeSeedData('classic')
        .allContentNodes.filter((node) => node.type === type)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

      if (options?.since) {
        const sinceDate = options.since instanceof Date ? options.since : new Date(options.since);
        if (!isNaN(sinceDate.getTime())) {
          filtered = filtered.filter(
            (node) => (node.updatedAt ?? node.createdAt).getTime() > sinceDate.getTime()
          );
        }
      }

      if (options?.limit !== undefined) {
        const limit = Math.floor(Number(options.limit));
        if (!isNaN(limit) && limit > 0) {
          filtered = filtered.slice(0, limit > 100 ? 100 : limit);
        }
      }

      return filtered.map((node) => parseStoredContentNode(node));
    }

    const where: any = { type };
    if (options?.since) {
      const sinceDate = options.since instanceof Date ? options.since : new Date(options.since);
      if (!isNaN(sinceDate.getTime())) {
        where.updatedAt = { gt: sinceDate };
      }
    }

    const queryArgs: any = {
      where,
      orderBy: { createdAt: 'desc' },
    };

    if (options?.limit !== undefined) {
      const limit = Math.floor(Number(options.limit));
      if (!isNaN(limit) && limit > 0) {
        queryArgs.take = limit > 100 ? 100 : limit;
      }
    }

    const nodes = await this.client.contentNode.findMany(queryArgs);
    return nodes.map((n: any) => parseStoredContentNode(n));
  }

  async getPublicPhotos(options?: GetPublicPhotosOptions): Promise<ContentNodeDTO[]> {
    let take: number | undefined;
    if (options?.limit !== undefined) {
      const limit = Math.floor(Number(options.limit));
      if (!isNaN(limit) && limit > 0) {
        const clamped = limit > PHOTOS_MAX_PAGE_LIMIT ? PHOTOS_MAX_PAGE_LIMIT : limit;
        take = options.peekNext ? clamped + 1 : clamped;
      }
    }

    const category =
      options?.category === 'curated' || options?.category === 'guest'
        ? options.category
        : undefined;
    const decodedCursor = options?.cursor ? decodePhotoCursor(options.cursor) : null;

    if (isStaticExportBuild()) {
      let photos = buildArchetypeSeedData('classic').publicPhotos.map((node) =>
        parseStoredPhotoNode(node)
      );
      if (category === 'guest') {
        photos = photos.filter((node) => Boolean(node.tags?.includes('guest-upload')));
      } else if (category === 'curated') {
        photos = photos.filter((node) => !node.tags?.includes('guest-upload'));
      }
      if (options?.since) {
        const sinceDate = options.since instanceof Date ? options.since : new Date(options.since);
        if (!isNaN(sinceDate.getTime())) {
          photos = photos.filter(
            (node) => (node.updatedAt ?? node.createdAt).getTime() > sinceDate.getTime()
          );
        }
      }
      photos.sort((a, b) => {
        const diff = b.createdAt.getTime() - a.createdAt.getTime();
        return diff !== 0 ? diff : a.id === b.id ? 0 : b.id > a.id ? 1 : -1;
      });
      if (decodedCursor) {
        const cursorMs = decodedCursor.createdAt.getTime();
        photos = photos.filter((node) => {
          const nodeMs = node.createdAt.getTime();
          return nodeMs < cursorMs || (nodeMs === cursorMs && node.id < decodedCursor.id);
        });
      }
      if (take !== undefined) {
        photos = photos.slice(0, take);
      }
      return photos;
    }

    if (typeof this.client?.$queryRaw === 'function') {
      const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
      const weddingPartyMemberTable = Prisma.raw(qualifyPostgresTable('WeddingPartyMember'));
      const attractionTable = Prisma.raw(qualifyPostgresTable('Attraction'));
      const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));

      let sinceDate: Date | undefined;
      if (options?.since) {
        const parsedSince = options.since instanceof Date ? options.since : new Date(options.since);
        if (!isNaN(parsedSince.getTime())) {
          sinceDate = parsedSince;
        }
      }

      const sinceClause = sinceDate
        ? Prisma.sql`AND cn."updatedAt" > ${sinceDate}`
        : Prisma.empty;
      const categoryClause =
        category === 'guest'
          ? Prisma.sql`AND COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false)`
          : category === 'curated'
            ? Prisma.sql`AND NOT COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false)`
            : Prisma.empty;
      const cursorClause = decodedCursor
        ? Prisma.sql`AND (cn."createdAt" < ${decodedCursor.createdAt} OR (cn."createdAt" = ${decodedCursor.createdAt} AND cn."id" < ${decodedCursor.id}))`
        : Prisma.empty;
      const orderByClause =
        sinceDate && take === undefined
          ? Prisma.sql`ORDER BY cn."updatedAt" DESC`
          : Prisma.sql`ORDER BY cn."createdAt" DESC, cn."id" DESC`;
      const limitClause = take !== undefined
        ? Prisma.sql`LIMIT ${take}`
        : Prisma.empty;

      const rows = await this.client.$queryRaw(Prisma.sql`
        SELECT cn."id", cn."type", COALESCE(cn."tags", ARRAY[]::text[]) AS "tags", cn."data", cn."createdAt", cn."updatedAt"
        FROM ${contentNodeTable} AS cn
        WHERE cn."type" = 'Photo'
          AND jsonb_typeof(cn."data") = 'object'
          AND (cn."data"->>'status') = 'APPROVED'
          AND (cn."data"->>'isVisible') = 'true'
          AND cn."data"->'status' = '"APPROVED"'::jsonb
          AND cn."data"->'isVisible' = 'true'::jsonb
          ${sinceClause}
          ${categoryClause}
          ${cursorClause}
          AND (
            COALESCE(jsonb_typeof(cn."data"->'mediaId') <> 'string', true)
            OR (cn."data"->>'mediaId') = ''
            OR COALESCE(cn."data"->'publishToGallery' = 'true'::jsonb, false)
            OR COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false)
            OR (
              NOT EXISTS (
                SELECT 1
                FROM ${weddingPartyMemberTable} AS wpm
                WHERE wpm."photoId" = (cn."data"->>'mediaId')
              )
              AND NOT EXISTS (
                SELECT 1
                FROM ${attractionTable} AS a
                WHERE a."imageId" = (cn."data"->>'mediaId')
              )
              AND NOT EXISTS (
                SELECT 1
                FROM ${registryItemTable} AS ri
                WHERE ri."imageId" = (cn."data"->>'mediaId')
              )
            )
          )
        ${orderByClause}
        ${limitClause}
      `);

      const parsed = Array.isArray(rows) ? rows.map((n: any) => parseStoredPhotoNode(n)) : [];
      if (sinceDate && take === undefined && parsed.length > 1) {
        parsed.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      }
      return parsed;
    }

    const andFilters: any[] = [
      { data: { path: ['status'], equals: 'APPROVED' } },
      { data: { path: ['isVisible'], equals: true } },
    ];

    if (category === 'guest') {
      andFilters.push({ tags: { has: 'guest-upload' } });
    } else if (category === 'curated') {
      andFilters.push({ NOT: { tags: { has: 'guest-upload' } } });
    }

    if (decodedCursor) {
      andFilters.push({
        OR: [
          { createdAt: { lt: decodedCursor.createdAt } },
          { AND: [{ createdAt: decodedCursor.createdAt }, { id: { lt: decodedCursor.id } }] },
        ],
      });
    }

    if (take !== undefined && this.client.media?.findMany) {
      const boundMedia = await this.client.media.findMany({
        where: {
          OR: [
            { weddingPartyMembers: { some: {} } },
            { attractions: { some: {} } },
            { registryItems: { some: {} } },
          ],
        },
        select: { id: true },
      });
      const boundMediaIds = Array.isArray(boundMedia)
        ? boundMedia.map((m: { id: string }) => m.id).filter(Boolean)
        : [];
      if (boundMediaIds.length > 0) {
        andFilters.push({
          OR: [
            { tags: { has: 'guest-upload' } },
            { data: { path: ['publishToGallery'], equals: true } },
            { data: { path: ['mediaId'], equals: Prisma.AnyNull } },
            {
              NOT: {
                OR: boundMediaIds.map((mediaId: string) => ({
                  data: { path: ['mediaId'], equals: mediaId },
                })),
              },
            },
          ],
        });
      }
    }

    const where: any = {
      type: 'Photo',
      AND: andFilters,
    };

    if (options?.since) {
      const sinceDate = options.since instanceof Date ? options.since : new Date(options.since);
      if (!isNaN(sinceDate.getTime())) {
        where.updatedAt = { gt: sinceDate };
      }
    }

    const queryArgs: any = {
      where,
      orderBy:
        decodedCursor || options?.peekNext || take !== undefined
          ? [{ createdAt: 'desc' }, { id: 'desc' }]
          : { createdAt: 'desc' },
    };

    if (take !== undefined) {
      queryArgs.take = take;
    }

    const nodes = await this.client.contentNode.findMany(queryArgs);
    const parsedNodes = nodes.map((n: any) => parseStoredPhotoNode(n));

    if (take === undefined && parsedNodes.length > 0 && this.client.media?.findMany) {
      const candidateMediaIds = Array.from(
        new Set<string>(
          parsedNodes
            .map((node: ContentNodeDTO) => {
              const data = node.data as { mediaId?: string; publishToGallery?: boolean } | undefined;
              if (!data?.mediaId || data.publishToGallery === true || node.tags?.includes('guest-upload')) {
                return null;
              }
              return data.mediaId;
            })
            .filter((id: string | null): id is string => Boolean(id))
        )
      );

      if (candidateMediaIds.length > 0) {
        const excludedMediaIds = await this.getEntityBoundMediaIds(candidateMediaIds);
        if (excludedMediaIds.size > 0) {
          return parsedNodes.filter((node: ContentNodeDTO) => {
            const data = node.data as { mediaId?: string; publishToGallery?: boolean } | undefined;
            if (
              data?.mediaId &&
              data.publishToGallery !== true &&
              !node.tags?.includes('guest-upload') &&
              excludedMediaIds.has(data.mediaId)
            ) {
              return false;
            }
            return true;
          });
        }
      }
    }

    return parsedNodes;
  }

  async getActivePublicPhotoIds(): Promise<string[]> {
    if (isStaticExportBuild()) {
      return buildArchetypeSeedData('classic').publicPhotos.map((node) => node.id);
    }

    if (typeof this.client?.$queryRaw === 'function') {
      const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
      const weddingPartyMemberTable = Prisma.raw(qualifyPostgresTable('WeddingPartyMember'));
      const attractionTable = Prisma.raw(qualifyPostgresTable('Attraction'));
      const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));

      const rows = await this.client.$queryRaw(Prisma.sql`
        SELECT cn."id"
        FROM ${contentNodeTable} AS cn
        WHERE cn."type" = 'Photo'
          AND jsonb_typeof(cn."data") = 'object'
          AND (cn."data"->>'status') = 'APPROVED'
          AND (cn."data"->>'isVisible') = 'true'
          AND cn."data"->'status' = '"APPROVED"'::jsonb
          AND cn."data"->'isVisible' = 'true'::jsonb
          AND (
            COALESCE(jsonb_typeof(cn."data"->'mediaId') <> 'string', true)
            OR (cn."data"->>'mediaId') = ''
            OR COALESCE(cn."data"->'publishToGallery' = 'true'::jsonb, false)
            OR COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false)
            OR (
              NOT EXISTS (
                SELECT 1
                FROM ${weddingPartyMemberTable} AS wpm
                WHERE wpm."photoId" = (cn."data"->>'mediaId')
              )
              AND NOT EXISTS (
                SELECT 1
                FROM ${attractionTable} AS a
                WHERE a."imageId" = (cn."data"->>'mediaId')
              )
              AND NOT EXISTS (
                SELECT 1
                FROM ${registryItemTable} AS ri
                WHERE ri."imageId" = (cn."data"->>'mediaId')
              )
            )
          )
        ORDER BY cn."createdAt" DESC
      `);

      if (!Array.isArray(rows)) {
        return [];
      }

      return rows
        .map((row: { id?: unknown }) => (typeof row?.id === 'string' ? row.id : null))
        .filter((id: string | null): id is string => Boolean(id));
    }

    if (typeof this.client?.contentNode?.findMany !== 'function') {
      return [];
    }

    const nodes = await this.client.contentNode.findMany({
      where: {
        type: 'Photo',
        AND: [
          { data: { path: ['status'], equals: 'APPROVED' } },
          { data: { path: ['isVisible'], equals: true } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        tags: true,
        data: true,
      },
    });

    if (!Array.isArray(nodes) || nodes.length === 0) {
      return [];
    }

    const validNodes = nodes.filter(
      (
        node: unknown
      ): node is { id: string; tags?: string[] | null; data: Record<string, unknown> } =>
        Boolean(
          node &&
          typeof node === 'object' &&
          typeof (node as { id?: unknown }).id === 'string' &&
          (node as { id: string }).id.length > 0 &&
          (node as { data?: unknown }).data !== null &&
          typeof (node as { data?: unknown }).data === 'object' &&
          !Array.isArray((node as { data?: unknown }).data)
        )
    );

    if (validNodes.length === 0) {
      return [];
    }

    const candidateMediaIds = Array.from(
      new Set<string>(
        validNodes
          .map((node) => {
            const mediaId =
              typeof node.data.mediaId === 'string' && node.data.mediaId.length > 0
                ? node.data.mediaId
                : null;
            const tags = Array.isArray(node.tags) ? node.tags : [];
            if (!mediaId || node.data.publishToGallery === true || tags.includes('guest-upload')) {
              return null;
            }
            return mediaId;
          })
          .filter((id: string | null): id is string => Boolean(id))
      )
    );

    if (candidateMediaIds.length > 0) {
      const excludedMediaIds = await this.getEntityBoundMediaIds(candidateMediaIds);
      if (excludedMediaIds.size > 0) {
        return validNodes
          .filter((node) => {
            const mediaId =
              typeof node.data.mediaId === 'string' && node.data.mediaId.length > 0
                ? node.data.mediaId
                : null;
            const tags = Array.isArray(node.tags) ? node.tags : [];
            if (
              mediaId &&
              node.data.publishToGallery !== true &&
              !tags.includes('guest-upload') &&
              excludedMediaIds.has(mediaId)
            ) {
              return false;
            }
            return true;
          })
          .map((node) => node.id);
      }
    }

    return validNodes.map((node) => node.id);
  }

  async getPublicPhotoCounts(): Promise<PhotoCategoryCounts> {
    if (isStaticExportBuild()) {
      const publicPhotos = buildArchetypeSeedData('classic').publicPhotos;
      let curated = 0;
      let guest = 0;
      for (const node of publicPhotos) {
        if (node.tags?.includes('guest-upload')) {
          guest += 1;
        } else {
          curated += 1;
        }
      }
      return { curated, guest };
    }

    if (typeof this.client?.$queryRaw === 'function') {
      const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
      const weddingPartyMemberTable = Prisma.raw(qualifyPostgresTable('WeddingPartyMember'));
      const attractionTable = Prisma.raw(qualifyPostgresTable('Attraction'));
      const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));

      const rows = await this.client.$queryRaw(Prisma.sql`
        SELECT
          COUNT(*) FILTER (WHERE NOT COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false))::int AS "curated",
          COUNT(*) FILTER (WHERE COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false))::int AS "guest"
        FROM ${contentNodeTable} AS cn
        WHERE cn."type" = 'Photo'
          AND jsonb_typeof(cn."data") = 'object'
          AND (cn."data"->>'status') = 'APPROVED'
          AND (cn."data"->>'isVisible') = 'true'
          AND cn."data"->'status' = '"APPROVED"'::jsonb
          AND cn."data"->'isVisible' = 'true'::jsonb
          AND (
            COALESCE(jsonb_typeof(cn."data"->'mediaId') <> 'string', true)
            OR (cn."data"->>'mediaId') = ''
            OR COALESCE(cn."data"->'publishToGallery' = 'true'::jsonb, false)
            OR COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false)
            OR (
              NOT EXISTS (
                SELECT 1
                FROM ${weddingPartyMemberTable} AS wpm
                WHERE wpm."photoId" = (cn."data"->>'mediaId')
              )
              AND NOT EXISTS (
                SELECT 1
                FROM ${attractionTable} AS a
                WHERE a."imageId" = (cn."data"->>'mediaId')
              )
              AND NOT EXISTS (
                SELECT 1
                FROM ${registryItemTable} AS ri
                WHERE ri."imageId" = (cn."data"->>'mediaId')
              )
            )
          )
      `);

      const row = Array.isArray(rows) ? (rows[0] as { curated?: unknown; guest?: unknown } | undefined) : undefined;
      return {
        curated: Math.max(0, Number(row?.curated ?? 0) || 0),
        guest: Math.max(0, Number(row?.guest ?? 0) || 0),
      };
    }

    const snapshot = await this.getActivePublicPhotoSnapshot();
    return snapshot.counts ?? { curated: snapshot.activeIds.length, guest: 0 };
  }

  async getActivePublicPhotoSnapshot(): Promise<ActivePublicPhotoSnapshot> {
    if (isStaticExportBuild()) {
      const publicPhotos = buildArchetypeSeedData('classic').publicPhotos;
      let maxMs = -Infinity;
      const activeIds: string[] = [];
      let curated = 0;
      let guest = 0;
      for (const node of publicPhotos) {
        activeIds.push(node.id);
        if (node.tags?.includes('guest-upload')) {
          guest += 1;
        } else {
          curated += 1;
        }
        const ts = node.updatedAt ?? node.createdAt;
        if (ts) {
          const ms = new Date(ts).getTime();
          if (!Number.isNaN(ms) && ms > maxMs) {
            maxMs = ms;
          }
        }
      }
      return {
        activeIds,
        maxUpdatedAt: maxMs > -Infinity ? new Date(maxMs) : null,
        counts: { curated, guest },
      };
    }

    if (typeof this.client?.$queryRaw === 'function') {
      const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
      const weddingPartyMemberTable = Prisma.raw(qualifyPostgresTable('WeddingPartyMember'));
      const attractionTable = Prisma.raw(qualifyPostgresTable('Attraction'));
      const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));

      const rows = await this.client.$queryRaw(Prisma.sql`
        SELECT
          cn."id",
          cn."updatedAt",
          COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false) AS "isGuestUpload"
        FROM ${contentNodeTable} AS cn
        WHERE cn."type" = 'Photo'
          AND jsonb_typeof(cn."data") = 'object'
          AND (cn."data"->>'status') = 'APPROVED'
          AND (cn."data"->>'isVisible') = 'true'
          AND cn."data"->'status' = '"APPROVED"'::jsonb
          AND cn."data"->'isVisible' = 'true'::jsonb
          AND (
            COALESCE(jsonb_typeof(cn."data"->'mediaId') <> 'string', true)
            OR (cn."data"->>'mediaId') = ''
            OR COALESCE(cn."data"->'publishToGallery' = 'true'::jsonb, false)
            OR COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false)
            OR (
              NOT EXISTS (
                SELECT 1
                FROM ${weddingPartyMemberTable} AS wpm
                WHERE wpm."photoId" = (cn."data"->>'mediaId')
              )
              AND NOT EXISTS (
                SELECT 1
                FROM ${attractionTable} AS a
                WHERE a."imageId" = (cn."data"->>'mediaId')
              )
              AND NOT EXISTS (
                SELECT 1
                FROM ${registryItemTable} AS ri
                WHERE ri."imageId" = (cn."data"->>'mediaId')
              )
            )
          )
        ORDER BY cn."createdAt" DESC
      `);

      if (!Array.isArray(rows)) {
        return { activeIds: [], maxUpdatedAt: null, counts: { curated: 0, guest: 0 } };
      }

      const activeIds: string[] = [];
      let maxMs = -Infinity;
      let curated = 0;
      let guest = 0;
      for (const row of rows as Array<{ id?: unknown; updatedAt?: unknown; isGuestUpload?: unknown }>) {
        if (typeof row?.id === 'string' && row.id.length > 0) {
          activeIds.push(row.id);
          if (row.isGuestUpload === true) {
            guest += 1;
          } else {
            curated += 1;
          }
          if (row.updatedAt !== undefined && row.updatedAt !== null) {
            const ms =
              row.updatedAt instanceof Date
                ? row.updatedAt.getTime()
                : new Date(String(row.updatedAt)).getTime();
            if (!Number.isNaN(ms) && ms > maxMs) {
              maxMs = ms;
            }
          }
        }
      }

      return {
        activeIds,
        maxUpdatedAt: maxMs > -Infinity ? new Date(maxMs) : null,
        counts: { curated, guest },
      };
    }

    if (typeof this.client?.contentNode?.findMany !== 'function') {
      return { activeIds: [], maxUpdatedAt: null, counts: { curated: 0, guest: 0 } };
    }

    const nodes = await this.client.contentNode.findMany({
      where: {
        type: 'Photo',
        AND: [
          { data: { path: ['status'], equals: 'APPROVED' } },
          { data: { path: ['isVisible'], equals: true } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        tags: true,
        data: true,
        updatedAt: true,
      },
    });

    if (!Array.isArray(nodes) || nodes.length === 0) {
      return { activeIds: [], maxUpdatedAt: null, counts: { curated: 0, guest: 0 } };
    }

    const validNodes = nodes.filter(
      (
        node: unknown
      ): node is {
        id: string;
        tags?: string[] | null;
        data: Record<string, unknown>;
        updatedAt?: Date | string | null;
      } =>
        Boolean(
          node &&
          typeof node === 'object' &&
          typeof (node as { id?: unknown }).id === 'string' &&
          (node as { id: string }).id.length > 0 &&
          (node as { data?: unknown }).data !== null &&
          typeof (node as { data?: unknown }).data === 'object' &&
          !Array.isArray((node as { data?: unknown }).data)
        )
    );

    if (validNodes.length === 0) {
      return { activeIds: [], maxUpdatedAt: null, counts: { curated: 0, guest: 0 } };
    }

    const candidateMediaIds = Array.from(
      new Set<string>(
        validNodes
          .map((node) => {
            const mediaId =
              typeof node.data.mediaId === 'string' && node.data.mediaId.length > 0
                ? node.data.mediaId
                : null;
            const tags = Array.isArray(node.tags) ? node.tags : [];
            if (!mediaId || node.data.publishToGallery === true || tags.includes('guest-upload')) {
              return null;
            }
            return mediaId;
          })
          .filter((id: string | null): id is string => Boolean(id))
      )
    );

    let retainedNodes = validNodes;
    if (candidateMediaIds.length > 0) {
      const excludedMediaIds = await this.getEntityBoundMediaIds(candidateMediaIds);
      if (excludedMediaIds.size > 0) {
        retainedNodes = validNodes.filter((node) => {
          const mediaId =
            typeof node.data.mediaId === 'string' && node.data.mediaId.length > 0
              ? node.data.mediaId
              : null;
          const tags = Array.isArray(node.tags) ? node.tags : [];
          if (
            mediaId &&
            node.data.publishToGallery !== true &&
            !tags.includes('guest-upload') &&
            excludedMediaIds.has(mediaId)
          ) {
            return false;
          }
          return true;
        });
      }
    }

    let maxMs = -Infinity;
    const activeIds: string[] = [];
    let curated = 0;
    let guest = 0;
    for (const node of retainedNodes) {
      activeIds.push(node.id);
      const tags = Array.isArray(node.tags) ? node.tags : [];
      if (tags.includes('guest-upload')) {
        guest += 1;
      } else {
        curated += 1;
      }
      if (node.updatedAt) {
        const ms =
          node.updatedAt instanceof Date
            ? node.updatedAt.getTime()
            : new Date(node.updatedAt).getTime();
        if (!Number.isNaN(ms) && ms > maxMs) {
          maxMs = ms;
        }
      }
    }

    return {
      activeIds,
      maxUpdatedAt: maxMs > -Infinity ? new Date(maxMs) : null,
      counts: { curated, guest },
    };
  }

  async getEntityBoundMediaIds(
    mediaIds: string[],
    client: any = this.client
  ): Promise<Set<string>> {
    if (!mediaIds.length) {
      return new Set();
    }

    if (isStaticExportBuild()) {
      const boundSet = new Set(buildArchetypeSeedData('classic').boundMediaIds);
      return new Set(mediaIds.filter((id) => boundSet.has(id)));
    }

    if (!client?.media?.findMany) {
      return new Set();
    }

    const boundMedia = await client.media.findMany({
      where: {
        id: { in: mediaIds },
        OR: [
          { weddingPartyMembers: { some: {} } },
          { attractions: { some: {} } },
          { registryItems: { some: {} } },
        ],
      },
      select: { id: true },
    });

    return new Set(boundMedia.map((m: { id: string }) => m.id));
  }

  async createNode(data: { type: string; tags?: string[]; data: any }, author: string = 'System'): Promise<ContentNodeDTO> {
    const created = await executeInTransaction(this.client, async (tx) => {
      const node = await tx.contentNode.create({
        data: {
          type: data.type,
          tags: data.tags || [],
          data: data.data,
        }
      });
      await createAuditSnapshot('ContentNode', node.id, node, author, tx);
      return ContentNodeSchema.parse(node);
    });
    if (created.type === 'Photo') {
      const assetUrl = extractAssetUrlFromNodeData(created.data);
      if (assetUrl) {
        invalidateUploadAccessCacheForUrls([assetUrl]);
      } else {
        clearUploadAccessCache();
      }
      invalidatePhotoPollSnapshotCache();
    }
    return created;
  }

  async getNodeById(id: string): Promise<ContentNodeDTO | null> {
    if (isStaticExportBuild()) {
      const found = buildArchetypeSeedData('classic').allContentNodes.find(
        (candidate) => candidate.id === id
      );
      return found ? parseStoredContentNode(found) : null;
    }

    const node = await this.client.contentNode.findUnique({
      where: { id }
    });
    if (!node) return null;
    return parseStoredContentNode(node);
  }

  async updateNode(id: string, data: { tags?: string[]; data?: any }, author: string = 'System'): Promise<ContentNodeDTO> {
    const updated = await executeInTransaction(this.client, async (tx) => {
      const updatedNode = await tx.contentNode.update({
        where: { id },
        data: {
          ...(data.tags !== undefined ? { tags: data.tags } : {}),
          ...(data.data !== undefined ? { data: data.data } : {}),
        }
      });
      await createAuditSnapshot('ContentNode', updatedNode.id, updatedNode, author, tx);
      return ContentNodeSchema.parse(updatedNode);
    });
    if (updated.type === 'Photo') {
      const urls = [
        extractAssetUrlFromNodeData(updated.data),
        extractAssetUrlFromNodeData(data.data),
      ].filter((url): url is string => url !== null);
      if (urls.length > 0) {
        invalidateUploadAccessCacheForUrls(urls);
      } else {
        clearUploadAccessCache();
      }
      invalidatePhotoPollSnapshotCache();
    }
    return updated;
  }

  async deleteNode(id: string, author: string = 'System'): Promise<void> {
    const deletedNode = await executeInTransaction(this.client, async (tx) => {
      const node = await tx.contentNode.findUnique({ where: { id } });
      if (node) {
        await tx.contentNode.delete({ where: { id } });
        await createAuditSnapshot('ContentNode', id, { deleted: true, previous: node }, author, tx);
      }
      return node;
    });
    if (deletedNode?.type === 'Photo') {
      const assetUrl = extractAssetUrlFromNodeData(deletedNode.data);
      if (assetUrl) {
        invalidateUploadAccessCacheForUrls([assetUrl]);
      } else {
        clearUploadAccessCache();
      }
      invalidatePhotoPollSnapshotCache();
    }
  }

  async approvePhotosBatch(
    ids: string[],
    author: string = 'System',
    pendingEdits?: Record<string, PhotoMetadataOverrides>
  ): Promise<ContentNodeDTO[]> {
    const uniqueIds = Array.from(
      new Set((ids || []).filter((id): id is string => typeof id === 'string' && id.length > 0))
    );
    if (uniqueIds.length === 0) {
      return [];
    }

    const editedIds = uniqueIds.filter((id) => {
      const edit = pendingEdits?.[id];
      return edit !== undefined && (edit.caption !== undefined || edit.uploaderName !== undefined);
    });
    const editedIdSet = new Set(editedIds);
    const uneditedIds = uniqueIds.filter((id) => !editedIdSet.has(id));

    const approvedNodes = await executeInTransaction(this.client, async (tx) => {
      const updatedRawNodes: any[] = [];

      if (uneditedIds.length > 0) {
        if (typeof tx.$queryRaw === 'function') {
          const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
          const rows = await tx.$queryRaw(Prisma.sql`
            UPDATE ${contentNodeTable}
            SET
              "data" = COALESCE(
                CASE WHEN jsonb_typeof("data") = 'object' THEN "data" ELSE '{}'::jsonb END,
                '{}'::jsonb
              ) || '{"status":"APPROVED","isVisible":true}'::jsonb,
              "updatedAt" = NOW()
            WHERE "type" = 'Photo'
              AND "id" = ANY(${uneditedIds}::text[])
            RETURNING "id", "type", COALESCE("tags", ARRAY[]::text[]) AS "tags", "data", "createdAt", "updatedAt"
          `);
          if (Array.isArray(rows)) {
            for (const row of rows) {
              updatedRawNodes.push(normalizeRawRecordDates(row));
            }
          }
        } else if (typeof tx.contentNode?.findMany === 'function') {
          const existingNodes = await tx.contentNode.findMany({
            where: {
              id: { in: uneditedIds },
              type: 'Photo',
            },
          });
          for (const node of existingNodes) {
            const nextData = buildApprovedPhotoNodeData(node);
            const updated = await tx.contentNode.update({
              where: { id: node.id },
              data: { data: nextData },
            });
            updatedRawNodes.push(normalizeRawRecordDates(updated));
          }
        }
      }

      if (editedIds.length > 0) {
        if (
          typeof tx.contentNode?.findMany === 'function' &&
          typeof tx.contentNode?.update === 'function'
        ) {
          const existingEditedNodes = await tx.contentNode.findMany({
            where: {
              id: { in: editedIds },
              type: 'Photo',
            },
          });
          for (const node of existingEditedNodes) {
            const currentNodeData =
              node.data && typeof node.data === 'object' && !Array.isArray(node.data)
                ? (node.data as Record<string, unknown>)
                : {};
            const previousAutoLabel = formatGuestPhotoFallbackLabel(
              currentNodeData.caption,
              currentNodeData.uploaderName
            );
            const nextData = buildApprovedPhotoNodeData(node, pendingEdits?.[node.id]);
            const updated = await tx.contentNode.update({
              where: { id: node.id },
              data: { data: nextData },
            });
            if (nextData.mediaId && nextData.altText && typeof tx.media?.update === 'function') {
              try {
                const existingMedia =
                  typeof tx.media?.findUnique === 'function'
                    ? await tx.media.findUnique({ where: { id: String(nextData.mediaId) } })
                    : undefined;
                const existingMediaAlt =
                  typeof existingMedia?.altText === 'string' ? existingMedia.altText.trim() : '';
                const shouldSyncMediaAlt =
                  existingMedia !== undefined && existingMedia !== null
                    ? !existingMedia.isDecorative &&
                      (!existingMediaAlt || existingMediaAlt === previousAutoLabel)
                    : !currentNodeData.altText ||
                      String(currentNodeData.altText).trim() === previousAutoLabel;
                if (shouldSyncMediaAlt) {
                  await tx.media.update({
                    where: { id: String(nextData.mediaId) },
                    data: { altText: String(nextData.altText) },
                  });
                }
              } catch {
                // Ignore optional media altText sync failure
              }
            }
            updatedRawNodes.push(normalizeRawRecordDates(updated));
          }
        } else if (typeof tx.$queryRaw === 'function') {
          const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
          const existingRows = await tx.$queryRaw(Prisma.sql`
            SELECT "id", "type", COALESCE("tags", ARRAY[]::text[]) AS "tags", "data", "createdAt", "updatedAt"
            FROM ${contentNodeTable}
            WHERE "type" = 'Photo'
              AND "id" = ANY(${editedIds}::text[])
          `);
          if (Array.isArray(existingRows)) {
            for (const row of existingRows) {
              const nextData = buildApprovedPhotoNodeData(row, pendingEdits?.[String(row.id)]);
              const nextJson = JSON.stringify(nextData);
              const updatedRows = await tx.$queryRaw(Prisma.sql`
                UPDATE ${contentNodeTable}
                SET "data" = ${nextJson}::jsonb, "updatedAt" = NOW()
                WHERE "type" = 'Photo'
                  AND "id" = ${String(row.id)}
                RETURNING "id", "type", COALESCE("tags", ARRAY[]::text[]) AS "tags", "data", "createdAt", "updatedAt"
              `);
              if (Array.isArray(updatedRows) && updatedRows[0]) {
                updatedRawNodes.push(normalizeRawRecordDates(updatedRows[0]));
              }
            }
          }
        }
      }

      if (updatedRawNodes.length === 0) {
        return [];
      }

      await createBatchAuditSnapshots('ContentNode', updatedRawNodes, author, tx);
      return updatedRawNodes.map((node) => parseStoredPhotoNode(node));
    });

    if (approvedNodes.length > 0) {
      invalidateUploadAccessCacheForUrls(
        approvedNodes.map((node) => extractAssetUrlFromNodeData(node.data))
      );
      invalidatePhotoPollSnapshotCache();
    }

    return approvedNodes;
  }

  async rejectPhotosBatch(
    ids: string[],
    author: string = 'System'
  ): Promise<string[]> {
    const uniqueIds = Array.from(
      new Set((ids || []).filter((id): id is string => typeof id === 'string' && id.length > 0))
    );
    if (uniqueIds.length === 0) {
      return [];
    }

    const { MediaRepository, mediaRepository, unlinkManagedStorageUrls } = await import(
      '@/features/media'
    );
    const mediaRepo =
      this.client && this.client !== mediaRepository.client
        ? new MediaRepository(this.client)
        : mediaRepository;

    const { deletedIds, urlsToUnlink, deletedNodeUrls } = await executeInTransaction(
      this.client,
      async (tx) => {
        let deletedRawNodes: any[] = [];

        if (typeof tx.$queryRaw === 'function') {
          const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
          const rows = await tx.$queryRaw(Prisma.sql`
            DELETE FROM ${contentNodeTable}
            WHERE "type" = 'Photo'
              AND "id" = ANY(${uniqueIds}::text[])
            RETURNING "id", "type", COALESCE("tags", ARRAY[]::text[]) AS "tags", "data", "createdAt", "updatedAt"
          `);
          deletedRawNodes = Array.isArray(rows)
            ? rows.map((row) => normalizeRawRecordDates(row))
            : [];
        } else if (typeof tx.contentNode?.findMany === 'function') {
          const existingNodes = await tx.contentNode.findMany({
            where: {
              id: { in: uniqueIds },
              type: 'Photo',
            },
          });
          if (Array.isArray(existingNodes) && existingNodes.length > 0) {
            const existingIds = existingNodes.map((node: { id: string }) => node.id);
            if (typeof tx.contentNode.deleteMany === 'function') {
              await tx.contentNode.deleteMany({
                where: { id: { in: existingIds } },
              });
            } else if (typeof tx.contentNode.delete === 'function') {
              for (const existingId of existingIds) {
                await tx.contentNode.delete({ where: { id: existingId } });
              }
            }
            deletedRawNodes = existingNodes.map((node: any) =>
              normalizeRawRecordDates(node)
            );
          }
        }

        if (deletedRawNodes.length === 0) {
          return {
            deletedIds: [] as string[],
            urlsToUnlink: [] as string[],
            deletedNodeUrls: [] as string[],
          };
        }

        await createBatchAuditSnapshots(
          'ContentNode',
          deletedRawNodes.map((node) => ({
            entityId: node.id,
            data: { deleted: true, previous: node },
          })),
          author,
          tx
        );

        const candidateMediaIds = Array.from(
          new Set(
            deletedRawNodes
              .map((node) => {
                const nodeData = node.data as { mediaId?: unknown } | null | undefined;
                return typeof nodeData?.mediaId === 'string' && nodeData.mediaId.trim()
                  ? nodeData.mediaId.trim()
                  : null;
              })
              .filter((mediaId): mediaId is string => Boolean(mediaId))
          )
        );

        let entityBoundMediaIds = new Set<string>();
        if (candidateMediaIds.length > 0) {
          entityBoundMediaIds = await this.getEntityBoundMediaIds(candidateMediaIds, tx);
        }

        const unboundMediaIds = candidateMediaIds.filter(
          (mediaId) => !entityBoundMediaIds.has(mediaId)
        );

        const deletedMediaList =
          unboundMediaIds.length > 0
            ? await mediaRepo.deleteMediaBatch(unboundMediaIds, author, {
              tx,
              skipLinkedNodeCleanup: true,
              skipStorageCleanup: true,
            })
            : [];

        const deletedMediaById = new Map(deletedMediaList.map((m) => [m.id, m]));
        const stillExistingUnboundIds = new Set<string>();
        if (
          unboundMediaIds.length > deletedMediaList.length &&
          typeof tx.media?.findMany === 'function'
        ) {
          const remainingIds = unboundMediaIds.filter((id) => !deletedMediaById.has(id));
          if (remainingIds.length > 0) {
            const remainingRows = await tx.media.findMany({
              where: { id: { in: remainingIds } },
              select: { id: true },
            });
            if (Array.isArray(remainingRows)) {
              for (const row of remainingRows) {
                if (row?.id) {
                  stillExistingUnboundIds.add(row.id);
                }
              }
            }
          }
        }

        const collectedUrls: string[] = [];
        for (const media of deletedMediaList) {
          if (typeof media.url === 'string' && media.url) {
            collectedUrls.push(media.url);
          }
        }

        for (const node of deletedRawNodes) {
          const nodeData = (node.data as { mediaId?: unknown; url?: unknown } | null) || {};
          const rawMediaId =
            typeof nodeData.mediaId === 'string' && nodeData.mediaId.trim()
              ? nodeData.mediaId.trim()
              : undefined;

          if (rawMediaId) {
            if (
              deletedMediaById.has(rawMediaId) ||
              entityBoundMediaIds.has(rawMediaId) ||
              stillExistingUnboundIds.has(rawMediaId)
            ) {
              continue;
            }
          }

          if (typeof nodeData.url === 'string' && nodeData.url) {
            collectedUrls.push(nodeData.url);
          }
        }

        const deletedNodeUrls = deletedRawNodes
          .map((node) => extractAssetUrlFromNodeData(node.data))
          .filter((url): url is string => url !== null);

        return {
          deletedIds: deletedRawNodes.map((node) => String(node.id)),
          urlsToUnlink: collectedUrls,
          deletedNodeUrls,
        };
      }
    );

    if (urlsToUnlink.length > 0 || deletedNodeUrls.length > 0) {
      invalidateUploadAccessCacheForUrls([...urlsToUnlink, ...deletedNodeUrls]);
    }
    if (deletedIds.length > 0) {
      invalidatePhotoPollSnapshotCache();
    }

    if (urlsToUnlink.length > 0) {
      await unlinkManagedStorageUrls(urlsToUnlink, 'ContentRepository.rejectPhotosBatch');
    }

    return deletedIds;
  }

}

export const contentRepository = new ContentRepository();
