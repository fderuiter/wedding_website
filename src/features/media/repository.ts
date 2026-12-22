import { prisma } from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import { MediaDTO, MediaSchema } from './schemas';
import { executeInTransaction } from '@/lib/transaction';
import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';
import { buildArchetypeSeedData } from '@/lib/sampleData/builder';
import { isStaticExportBuild } from '@/lib/staticExport';
import { logger } from '@/lib/logger';
import {
  clearUploadAccessCache,
  extractAssetUrlFromNodeData,
  invalidateUploadAccessCacheForUrls,
} from '@/lib/uploadAccessCache';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';
import { ApiError } from '@/utils/ApiError';
import {
  applyPhotoMetadataOverrides,
  formatGuestPhotoFallbackLabel,
  normalizeRawRecordDates,
  type ModerationStatus,
  type PhotoMetadataOverrides,
} from '@/utils/photoMetadata';
import {
  buildGalleryPhotoData,
  isManagedStorageAssetUrl,
  isNodePublishedToGallery,
  resolveNodeModerationStatus,
} from './photoMetadataHelpers';
export { isManagedStorageAssetUrl };
import {
  evaluateMediaExportEligibility,
  type LinkedPhotoNodeForExport,
} from '@/utils/exportEligibility';
import {
  persistGuestPhotosBatchInTx,
  type GuestPhotoBatchCreatedItem,
  type GuestPhotoBatchItemInput,
} from './guestPhotoBatchPersistence';

export interface MediaPaginationOptions {
  page?: number;
  limit?: number;
}

export interface PaginatedMediaResult {
  data: MediaDTO[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

type MediaWriteInput = Omit<
  MediaDTO,
  | 'id'
  | 'createdAt'
  | 'updatedAt'
  | 'isSample'
  | 'caption'
  | 'uploaderName'
  | 'moderationStatus'
  | 'exportEligible'
  | 'exportBlockReason'
> & {
  isSample?: boolean;
  publishToGallery?: boolean;
  caption?: string;
  uploaderName?: string;
};

const STORAGE_DELETE_CONCURRENCY = 8;

interface DeleteMediaBatchOptions {
  tx?: any;
  skipLinkedNodeCleanup?: boolean;
  skipStorageCleanup?: boolean;
}

export async function unlinkManagedStorageUrls(
  urls: Iterable<string | null | undefined>,
  logContext: string = 'MediaRepository.deleteMediaBatch'
): Promise<void> {
  const uniqueUrls: string[] = [];
  const seen = new Set<string>();
  for (const rawUrl of urls) {
    if (typeof rawUrl !== 'string') {
      continue;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed || seen.has(trimmed) || !isManagedStorageAssetUrl(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    uniqueUrls.push(trimmed);
  }

  if (uniqueUrls.length === 0) {
    return;
  }

  let storageProvider: Awaited<ReturnType<typeof import('@/utils/storage')['getStorageProvider']>>;
  try {
    const { getStorageProvider } = await import('@/utils/storage');
    storageProvider = getStorageProvider();
  } catch (err) {
    logger.warn(`[${logContext}] Storage provider initialization failed after DB commit`, {
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  const workerCount = Math.min(STORAGE_DELETE_CONCURRENCY, uniqueUrls.length);
  let cursor = 0;

  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < uniqueUrls.length) {
      const index = cursor;
      cursor += 1;
      const url = uniqueUrls[index]!;
      try {
        await storageProvider.delete(url);
      } catch (err) {
        logger.warn(`[${logContext}] Storage cleanup failed after DB commit`, {
          url,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  });

  await Promise.all(workers);
}

interface SyncLinkedPhotoNodesOptions {
  tx: any;
  mediaId: string;
  media: any;
  linkedNodes: any[];
  publishToGallery: boolean | undefined;
  requestedAltText: string | null | undefined;
  overrides?: PhotoMetadataOverrides;
  author: string;
}

async function syncLinkedPhotoNodesInTx(options: SyncLinkedPhotoNodesOptions): Promise<{
  media: any;
  moderationStatus: ModerationStatus | undefined;
  caption: string | undefined;
  uploaderName: string | undefined;
}> {
  const { tx, mediaId, linkedNodes, publishToGallery, requestedAltText, overrides, author } = options;
  let currentMedia = options.media;
  let moderationStatus: ModerationStatus | undefined =
    publishToGallery === true ? 'APPROVED' : undefined;
  let resolvedCaption: string | undefined = overrides?.caption?.trim() || undefined;
  let resolvedUploaderName: string | undefined = overrides?.uploaderName?.trim() || undefined;

  for (const existingNode of linkedNodes) {
    const existingData = (existingNode.data as Record<string, any>) || {};
    const withMetadata = applyPhotoMetadataOverrides(existingData, overrides);
    const effectiveCaption =
      typeof withMetadata.caption === 'string' && withMetadata.caption.trim()
        ? withMetadata.caption.trim()
        : undefined;
    const effectiveUploader =
      typeof withMetadata.uploaderName === 'string' && withMetadata.uploaderName.trim()
        ? withMetadata.uploaderName.trim()
        : undefined;

    if (overrides && !currentMedia.isDecorative) {
      const previousAutoLabel = formatGuestPhotoFallbackLabel(
        existingData.caption,
        existingData.uploaderName
      );
      const altWasAutoDerived =
        currentMedia.altText === existingData.title || currentMedia.altText === previousAutoLabel;
      const callerDidNotChangeAlt =
        requestedAltText === undefined || requestedAltText === existingData.altText;
      if (altWasAutoDerived && callerDidNotChangeAlt) {
        const nextAutoAlt = formatGuestPhotoFallbackLabel(effectiveCaption, effectiveUploader);
        currentMedia = await tx.media.update({
          where: { id: mediaId },
          data: { altText: nextAutoAlt },
        });
      }
    }

    let nextNodeData: Record<string, unknown>;
    let nextTags: string[] | undefined;

    if (publishToGallery === true) {
      const existingTags = Array.isArray(existingNode.tags) ? existingNode.tags : [];
      nextTags = existingTags.includes('gallery') ? existingTags : ['gallery', ...existingTags];
      nextNodeData = buildGalleryPhotoData(currentMedia, existingData, overrides);
      moderationStatus = 'APPROVED';
    } else if (publishToGallery === false) {
      const existingStatus = resolveNodeModerationStatus(existingData) ?? 'APPROVED';
      const effectiveLabel =
        !currentMedia.isDecorative && currentMedia.altText ? currentMedia.altText : undefined;
      const fallbackGuestLabel = formatGuestPhotoFallbackLabel(
        effectiveCaption,
        effectiveUploader,
        undefined
      );
      nextNodeData = {
        ...withMetadata,
        url: currentMedia.url,
        mediaId,
        altText: effectiveLabel ?? (currentMedia.isDecorative ? undefined : fallbackGuestLabel),
        ...(currentMedia.isDecorative
          ? { title: undefined }
          : fallbackGuestLabel !== undefined
            ? { title: fallbackGuestLabel }
            : {}),
        status: existingStatus,
        isVisible: false,
        ...(existingStatus === 'APPROVED' ? { publishToGallery: false } : {}),
      };
      moderationStatus = existingStatus;
    } else {
      const effectiveLabel =
        !currentMedia.isDecorative && currentMedia.altText ? currentMedia.altText : undefined;
      const fallbackGuestLabel = formatGuestPhotoFallbackLabel(
        effectiveCaption,
        effectiveUploader,
        undefined
      );
      nextNodeData = {
        ...withMetadata,
        url: currentMedia.url,
        altText: effectiveLabel,
        ...(currentMedia.isDecorative
          ? { title: undefined }
          : fallbackGuestLabel !== undefined
            ? { title: fallbackGuestLabel }
            : {}),
      };
      moderationStatus = resolveNodeModerationStatus(nextNodeData);
    }

    resolvedCaption = effectiveCaption;
    resolvedUploaderName = effectiveUploader;

    const updatedNode = await tx.contentNode.update({
      where: { id: existingNode.id },
      data: {
        ...(nextTags !== undefined ? { tags: nextTags } : {}),
        data: nextNodeData,
      },
    });
    await createAuditSnapshot('ContentNode', updatedNode.id, updatedNode, author, tx);
  }

  return {
    media: currentMedia,
    moderationStatus,
    caption: resolvedCaption,
    uploaderName: resolvedUploaderName,
  };
}

export class MediaRepository {
  constructor(public client: any = prisma) {}

  async getAllMedia(options: MediaPaginationOptions = {}): Promise<PaginatedMediaResult> {
    let page = Math.floor(Number(options.page));
    if (isNaN(page) || page < 1) {
      page = 1;
    }

    let limit = Math.floor(Number(options.limit));
    if (isNaN(limit) || limit < 1) {
      limit = 20;
    }
    if (limit > 100) {
      limit = 100;
    }

    const skip = (page - 1) * limit;
    const take = limit;

    if (isStaticExportBuild()) {
      const seedData = buildArchetypeSeedData('classic');
      const seedMedia = seedData.media;
      const total = seedMedia.length;
      const data = seedMedia
        .slice(skip, skip + take)
        .map((item) => {
          const eligibility = evaluateMediaExportEligibility({
            url: item.url,
            isSample: item.isSample,
          });
          return MediaSchema.parse({
            ...item,
            exportEligible: eligibility.exportEligible,
            exportBlockReason: eligibility.exportBlockReason,
          });
        });
      const totalPages = total > 0 ? Math.ceil(total / limit) : 0;
      return {
        data,
        total,
        page,
        limit,
        totalPages,
      };
    }

    const [total, mediaList] = await Promise.all([
      this.client.media.count(),
      this.client.media.findMany({
        skip,
        take,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const publishedMediaIds = new Set<string>();
    const linkedNodesByMediaId = new Map<string, LinkedPhotoNodeForExport[]>();
    const entityBoundMediaIds = new Set<string>();
    const metadataByMediaId = new Map<
      string,
      { caption?: string; uploaderName?: string; moderationStatus?: ModerationStatus }
    >();
    const hasQueryRaw = typeof this.client.$queryRaw === 'function';
    const hasContentNodeFindMany = typeof this.client.contentNode?.findMany === 'function';
    const hasContentNodeLookup = hasQueryRaw || hasContentNodeFindMany;

    if (mediaList.length > 0) {
      const mediaIds = mediaList.map((m: { id: string }) => m.id);

      const fetchLinkedNodes = async (): Promise<Array<{ tags?: unknown; data: unknown }>> => {
        if (!hasContentNodeLookup) {
          return [];
        }
        if (hasQueryRaw) {
          const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
          const rawNodes = await this.client.$queryRaw(Prisma.sql`
            SELECT "tags", "data"
            FROM ${contentNodeTable}
            WHERE "type" = ${'Photo'}
              AND ("data"->>'mediaId') = ANY(${mediaIds}::text[])
          `);
          return Array.isArray(rawNodes) ? rawNodes : [];
        }
        if (hasContentNodeFindMany) {
          const foundNodes = await this.client.contentNode.findMany({
            where: {
              type: 'Photo',
              OR: mediaList.map((m: { id: string }) => ({
                data: {
                  path: ['mediaId'],
                  equals: m.id,
                },
              })),
            },
            select: { tags: true, data: true },
          });
          return Array.isArray(foundNodes) ? foundNodes : [];
        }
        return [];
      };

      const fetchEntityBoundIds = async (): Promise<string[]> => {
        try {
          const boundIds: string[] = [];
          if (hasQueryRaw) {
            const wpmTable = Prisma.raw(qualifyPostgresTable('WeddingPartyMember'));
            const attractionTable = Prisma.raw(qualifyPostgresTable('Attraction'));
            const registryTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));
            const boundRows = await this.client.$queryRaw(Prisma.sql`
              SELECT "photoId" AS "mediaId" FROM ${wpmTable} WHERE "photoId" = ANY(${mediaIds}::text[])
              UNION
              SELECT "imageId" AS "mediaId" FROM ${attractionTable} WHERE "imageId" = ANY(${mediaIds}::text[])
              UNION
              SELECT "imageId" AS "mediaId" FROM ${registryTable} WHERE "imageId" = ANY(${mediaIds}::text[])
            `);
            if (Array.isArray(boundRows)) {
              for (const row of boundRows as Array<{ mediaId?: unknown }>) {
                if (typeof row?.mediaId === 'string' && row.mediaId) {
                  boundIds.push(row.mediaId);
                }
              }
            }
          } else {
            const [wpmRows, attractionRows, registryRows] = await Promise.all([
              typeof this.client.weddingPartyMember?.findMany === 'function'
                ? this.client.weddingPartyMember.findMany({
                  where: { photoId: { in: mediaIds } },
                  select: { photoId: true },
                })
                : Promise.resolve([]),
              typeof this.client.attraction?.findMany === 'function'
                ? this.client.attraction.findMany({
                  where: { imageId: { in: mediaIds } },
                  select: { imageId: true },
                })
                : Promise.resolve([]),
              typeof this.client.registryItem?.findMany === 'function'
                ? this.client.registryItem.findMany({
                  where: { imageId: { in: mediaIds } },
                  select: { imageId: true },
                })
                : Promise.resolve([]),
            ]);
            for (const row of Array.isArray(wpmRows) ? wpmRows : []) {
              if (typeof row?.photoId === 'string' && row.photoId) {
                boundIds.push(row.photoId);
              }
            }
            for (const row of Array.isArray(attractionRows) ? attractionRows : []) {
              if (typeof row?.imageId === 'string' && row.imageId) {
                boundIds.push(row.imageId);
              }
            }
            for (const row of Array.isArray(registryRows) ? registryRows : []) {
              if (typeof row?.imageId === 'string' && row.imageId) {
                boundIds.push(row.imageId);
              }
            }
          }
          return boundIds;
        } catch {
          // Ignore optional entity-bound lookup failures in isolated unit mocks
          return [];
        }
      };

      const [linkedNodes, boundIds] = await Promise.all([
        fetchLinkedNodes(),
        fetchEntityBoundIds(),
      ]);

      for (const boundId of boundIds) {
        entityBoundMediaIds.add(boundId);
      }

      if (hasContentNodeLookup) {
        for (const node of linkedNodes) {
          const nodeData = node.data as Record<string, any> | null;
          if (nodeData?.mediaId) {
            const mediaIdStr = String(nodeData.mediaId);
            const existingList = linkedNodesByMediaId.get(mediaIdStr) ?? [];
            existingList.push({
              tags: Array.isArray(node.tags) ? (node.tags as string[]) : [],
              data: nodeData,
            });
            linkedNodesByMediaId.set(mediaIdStr, existingList);

            if (isNodePublishedToGallery(nodeData)) {
              publishedMediaIds.add(mediaIdStr);
            }
            const moderationStatus = resolveNodeModerationStatus(nodeData);
            const caption =
              typeof nodeData.caption === 'string' && nodeData.caption.trim()
                ? nodeData.caption.trim()
                : undefined;
            const uploaderName =
              typeof nodeData.uploaderName === 'string' && nodeData.uploaderName.trim()
                ? nodeData.uploaderName.trim()
                : undefined;

            const prevMeta = metadataByMediaId.get(mediaIdStr);
            const nextStatus =
              prevMeta?.moderationStatus === 'APPROVED'
                ? 'APPROVED'
                : moderationStatus === 'APPROVED'
                  ? 'APPROVED'
                  : prevMeta?.moderationStatus === 'PENDING'
                    ? 'PENDING'
                    : moderationStatus ?? prevMeta?.moderationStatus;

            metadataByMediaId.set(mediaIdStr, {
              caption: caption ?? prevMeta?.caption,
              uploaderName: uploaderName ?? prevMeta?.uploaderName,
              moderationStatus: nextStatus,
            });
          }
        }
      }
    }

    const data = mediaList.map((m: any) => {
      const photoMeta = metadataByMediaId.get(m.id);
      const linkedNodes = linkedNodesByMediaId.get(m.id) ?? [];
      const isEntityBound =
        entityBoundMediaIds.has(m.id) ||
        (Array.isArray(m.weddingPartyMembers) && m.weddingPartyMembers.length > 0) ||
        (Array.isArray(m.attractions) && m.attractions.length > 0) ||
        (Array.isArray(m.registryItems) && m.registryItems.length > 0);
      const eligibility = evaluateMediaExportEligibility({
        url: m.url,
        isSample: m.isSample,
        isEntityBound,
        linkedNodes,
      });
      return MediaSchema.parse({
        ...m,
        ...(hasContentNodeLookup ? { publishToGallery: publishedMediaIds.has(m.id) } : {}),
        ...(photoMeta?.moderationStatus ? { moderationStatus: photoMeta.moderationStatus } : {}),
        ...(photoMeta?.caption ? { caption: photoMeta.caption } : {}),
        ...(photoMeta?.uploaderName ? { uploaderName: photoMeta.uploaderName } : {}),
        exportEligible: eligibility.exportEligible,
        exportBlockReason: eligibility.exportBlockReason,
      });
    });
    const totalPages = total > 0 ? Math.ceil(total / limit) : 0;

    return {
      data,
      total,
      page,
      limit,
      totalPages,
    };
  }

  async createMedia(data: MediaWriteInput, author: string = 'System') {
    const { publishToGallery, caption, uploaderName, ...mediaData } = data;
    const trimmedCaption = caption?.trim() || undefined;
    const trimmedUploader = uploaderName?.trim() || undefined;

    const created = await executeInTransaction(this.client, async (tx) => {
      const media = await tx.media.create({ data: mediaData });
      await createAuditSnapshot('Media', media.id, media, author, tx);

      if (publishToGallery === true && tx.contentNode?.create) {
        const photoNode = await tx.contentNode.create({
          data: {
            type: 'Photo',
            tags: ['gallery', 'curated'],
            data: buildGalleryPhotoData(media, undefined, { caption, uploaderName }),
          },
        });
        await createAuditSnapshot('ContentNode', photoNode.id, photoNode, author, tx);
      }

      return MediaSchema.parse({
        ...media,
        ...(publishToGallery !== undefined ? { publishToGallery } : {}),
        ...(publishToGallery === true ? { moderationStatus: 'APPROVED' as const } : {}),
        ...(trimmedCaption ? { caption: trimmedCaption } : {}),
        ...(trimmedUploader ? { uploaderName: trimmedUploader } : {}),
      });
    });

    invalidateUploadAccessCacheForUrls([created.url]);
    invalidatePhotoPollSnapshotCache();
    return created;
  }

  async createGuestPhotosBatch(
    items: GuestPhotoBatchItemInput[],
    author: string = 'System'
  ): Promise<GuestPhotoBatchCreatedItem[]> {
    if (!items || items.length === 0) {
      return [];
    }

    const created = await executeInTransaction(this.client, (tx) =>
      persistGuestPhotosBatchInTx(tx, items, author)
    );
    invalidateUploadAccessCacheForUrls(created.map((item) => item.media.url));
    invalidatePhotoPollSnapshotCache();
    return created;
  }

  async updateMedia(id: string, data: Partial<MediaWriteInput>, author: string = 'System') {
    const { publishToGallery, caption, uploaderName, ...mediaData } = data;
    const hasMetadataOverrides = caption !== undefined || uploaderName !== undefined;
    const affectedUrls: Array<string | null | undefined> = [mediaData.url];

    const updated = await executeInTransaction(this.client, async (tx) => {
      let media =
        Object.keys(mediaData).length > 0
          ? await tx.media.update({ where: { id }, data: mediaData })
          : await tx.media.findUniqueOrThrow({ where: { id } });
      await createAuditSnapshot('Media', id, media, author, tx);
      affectedUrls.push(media.url);

      let resolvedPublishState = publishToGallery;
      let resolvedModerationStatus: ModerationStatus | undefined =
        publishToGallery === true ? 'APPROVED' : undefined;
      let resolvedCaption: string | undefined = caption?.trim() || undefined;
      let resolvedUploaderName: string | undefined = uploaderName?.trim() || undefined;

      const hasTxQueryRaw = typeof tx.$queryRaw === 'function';
      if (hasTxQueryRaw || tx.contentNode?.findMany) {
        let linkedNodes: any[] = [];
        if (hasTxQueryRaw) {
          const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
          const rawNodes = await tx.$queryRaw(Prisma.sql`
            SELECT "id", "type", COALESCE("tags", ARRAY[]::text[]) AS "tags", "data", "createdAt", "updatedAt"
            FROM ${contentNodeTable}
            WHERE "type" = 'Photo'
              AND ("data"->>'mediaId') = ${id}
          `);
          linkedNodes = Array.isArray(rawNodes)
            ? rawNodes.map((node) => normalizeRawRecordDates(node))
            : [];
        } else {
          linkedNodes = await tx.contentNode.findMany({
            where: {
              type: 'Photo',
              data: {
                path: ['mediaId'],
                equals: id,
              },
            },
          });
        }

        for (const node of linkedNodes) {
          affectedUrls.push(extractAssetUrlFromNodeData(node.data));
        }

        if (publishToGallery === true && linkedNodes.length === 0) {
          resolvedModerationStatus = 'APPROVED';
          const createdNode = await tx.contentNode.create({
            data: {
              type: 'Photo',
              tags: ['gallery', 'curated'],
              data: buildGalleryPhotoData(media, undefined, { caption, uploaderName }),
            },
          });
          await createAuditSnapshot('ContentNode', createdNode.id, createdNode, author, tx);
        } else if (linkedNodes.length > 0) {
          if (publishToGallery === undefined) {
            resolvedPublishState = linkedNodes.some((n: any) =>
              isNodePublishedToGallery(n.data as Record<string, any> | null)
            );
          }
          const synced = await syncLinkedPhotoNodesInTx({
            tx,
            mediaId: id,
            media,
            linkedNodes,
            publishToGallery,
            requestedAltText: data.altText,
            overrides: hasMetadataOverrides ? { caption, uploaderName } : undefined,
            author,
          });
          media = synced.media;
          resolvedModerationStatus = synced.moderationStatus;
          resolvedCaption = synced.caption;
          resolvedUploaderName = synced.uploaderName;
        }
      }

      return MediaSchema.parse({
        ...media,
        ...(resolvedPublishState !== undefined ? { publishToGallery: resolvedPublishState } : {}),
        ...(resolvedModerationStatus ? { moderationStatus: resolvedModerationStatus } : {}),
        ...(resolvedCaption ? { caption: resolvedCaption } : {}),
        ...(resolvedUploaderName ? { uploaderName: resolvedUploaderName } : {}),
      });
    });

    if (mediaData.url !== undefined) {
      clearUploadAccessCache();
    } else {
      invalidateUploadAccessCacheForUrls(affectedUrls);
    }
    invalidatePhotoPollSnapshotCache();

    return updated;
  }

  async deleteMedia(id: string, author: string = 'System') {
    const deletedNodeIds: string[] = [];
    const deletedMedia = await executeInTransaction(this.client, async (tx) => {
      if (typeof tx.media?.findUnique === 'function') {
        const mediaWithRefs = await tx.media.findUnique({
          where: { id },
          select: {
            id: true,
            weddingPartyMembers: { select: { id: true, name: true } },
            attractions: { select: { id: true, name: true } },
            registryItems: { select: { id: true, name: true } },
          },
        });
        if (!mediaWithRefs) {
          throw new ApiError(404, 'Media asset not found');
        }
        const linkedLabels: string[] = [];
        for (const member of mediaWithRefs.weddingPartyMembers ?? []) {
          linkedLabels.push(`WeddingPartyMember "${member.name}"`);
        }
        for (const attraction of mediaWithRefs.attractions ?? []) {
          linkedLabels.push(`Attraction "${attraction.name}"`);
        }
        for (const item of mediaWithRefs.registryItems ?? []) {
          linkedLabels.push(`RegistryItem "${item.name}"`);
        }
        if (linkedLabels.length > 0) {
          throw new ApiError(
            409,
            `Cannot delete media asset because it is linked to ${linkedLabels.join(', ')}. Unlink or replace the image first.`,
            { linkedRecords: linkedLabels }
          );
        }
      }

      const hasTxQueryRaw = typeof tx.$queryRaw === 'function';
      if (hasTxQueryRaw || tx.contentNode?.findMany) {
        let linkedNodes: any[] = [];
        if (hasTxQueryRaw) {
          const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
          const rawNodes = await tx.$queryRaw(Prisma.sql`
            SELECT "id", "type", COALESCE("tags", ARRAY[]::text[]) AS "tags", "data", "createdAt", "updatedAt"
            FROM ${contentNodeTable}
            WHERE "type" = 'Photo'
              AND ("data"->>'mediaId') = ${id}
          `);
          linkedNodes = Array.isArray(rawNodes)
            ? rawNodes.map((node) => normalizeRawRecordDates(node))
            : [];
        } else {
          linkedNodes = await tx.contentNode.findMany({
            where: {
              type: 'Photo',
              data: {
                path: ['mediaId'],
                equals: id,
              },
            },
          });
        }
        for (const node of linkedNodes) {
          await tx.contentNode.delete({ where: { id: node.id } });
          deletedNodeIds.push(node.id);
          await createAuditSnapshot(
            'ContentNode',
            node.id,
            { deleted: true, ...node },
            author,
            tx
          );
        }
      }

      let media: any;
      try {
        media = await tx.media.delete({ where: { id } });
      } catch (err: unknown) {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? (err as { code?: string }).code
            : undefined;
        if (code === 'P2003') {
          throw new ApiError(
            409,
            'Cannot delete media asset because it is still referenced by another record.'
          );
        }
        if (code === 'P2025') {
          throw new ApiError(404, 'Media asset not found');
        }
        throw err;
      }
      await createAuditSnapshot('Media', id, { deleted: true, ...media }, author, tx);
      const parsedMedia = MediaSchema.parse(media);
      Object.defineProperty(parsedMedia, 'deletedNodeIds', {
        value: deletedNodeIds,
        enumerable: false,
      });
      return parsedMedia;
    });

    invalidateUploadAccessCacheForUrls([deletedMedia.url]);
    invalidatePhotoPollSnapshotCache();

    if (isManagedStorageAssetUrl(deletedMedia.url)) {
      try {
        const { getStorageProvider } = await import('@/utils/storage');
        await getStorageProvider().delete(deletedMedia.url);
      } catch (err) {
        logger.warn('[MediaRepository.deleteMedia] Storage cleanup failed after DB commit', {
          mediaId: id,
          url: deletedMedia.url,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return deletedMedia;
  }

  async deleteMediaBatch(
    ids: string[],
    author: string = 'System',
    options: DeleteMediaBatchOptions = {}
  ): Promise<MediaDTO[]> {
    const uniqueIds = Array.from(
      new Set((ids || []).filter((id): id is string => typeof id === 'string' && id.length > 0))
    );
    if (uniqueIds.length === 0) {
      return [];
    }

    const deletedLinkedNodeUrls: string[] = [];

    const runInTx = async (tx: any): Promise<MediaDTO[]> => {
      if (!options.skipLinkedNodeCleanup) {
        let deletedLinkedNodes: any[] = [];
        if (typeof tx.$queryRaw === 'function') {
          const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));
          const rawNodes = await tx.$queryRaw(Prisma.sql`
            DELETE FROM ${contentNodeTable}
            WHERE "type" = 'Photo'
              AND ("data"->>'mediaId') = ANY(${uniqueIds}::text[])
            RETURNING "id", "type", COALESCE("tags", ARRAY[]::text[]) AS "tags", "data", "createdAt", "updatedAt"
          `);
          deletedLinkedNodes = Array.isArray(rawNodes)
            ? rawNodes.map((node) => normalizeRawRecordDates(node))
            : [];
        } else if (typeof tx.contentNode?.findMany === 'function') {
          const linkedNodes = await tx.contentNode.findMany({
            where: {
              type: 'Photo',
              OR: uniqueIds.map((mediaId) => ({
                data: {
                  path: ['mediaId'],
                  equals: mediaId,
                },
              })),
            },
          });
          if (Array.isArray(linkedNodes) && linkedNodes.length > 0) {
            const linkedIds = linkedNodes.map((node: { id: string }) => node.id);
            if (typeof tx.contentNode.deleteMany === 'function') {
              await tx.contentNode.deleteMany({
                where: { id: { in: linkedIds } },
              });
            } else if (typeof tx.contentNode.delete === 'function') {
              for (const linkedId of linkedIds) {
                await tx.contentNode.delete({ where: { id: linkedId } });
              }
            }
            deletedLinkedNodes = linkedNodes;
          }
        }

        if (deletedLinkedNodes.length > 0) {
          for (const node of deletedLinkedNodes) {
            const url = extractAssetUrlFromNodeData(node.data);
            if (url) {
              deletedLinkedNodeUrls.push(url);
            }
          }
          await createBatchAuditSnapshots(
            'ContentNode',
            deletedLinkedNodes.map((node) => ({ deleted: true, ...node })),
            author,
            tx
          );
        }
      }

      let rawDeletedMedia: any[] = [];
      if (typeof tx.$queryRaw === 'function') {
        const mediaTable = Prisma.raw(qualifyPostgresTable('Media'));
        const weddingPartyMemberTable = Prisma.raw(qualifyPostgresTable('WeddingPartyMember'));
        const attractionTable = Prisma.raw(qualifyPostgresTable('Attraction'));
        const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));
        const contentNodeTable = Prisma.raw(qualifyPostgresTable('ContentNode'));

        const rows = await tx.$queryRaw(Prisma.sql`
          DELETE FROM ${mediaTable} AS m
          WHERE m."id" = ANY(${uniqueIds}::text[])
            AND NOT EXISTS (
              SELECT 1 FROM ${weddingPartyMemberTable} AS wpm WHERE wpm."photoId" = m."id"
            )
            AND NOT EXISTS (
              SELECT 1 FROM ${attractionTable} AS a WHERE a."imageId" = m."id"
            )
            AND NOT EXISTS (
              SELECT 1 FROM ${registryItemTable} AS ri WHERE ri."imageId" = m."id"
            )
            AND NOT EXISTS (
              SELECT 1 FROM ${contentNodeTable} AS cn
              WHERE cn."type" = 'Photo' AND (cn."data"->>'mediaId') = m."id"
            )
          RETURNING m."id", m."url", m."altText", m."isDecorative", m."isSample", m."createdAt", m."updatedAt"
        `);
        rawDeletedMedia = Array.isArray(rows)
          ? rows.map((row) => normalizeRawRecordDates(row))
          : [];
      } else if (typeof tx.media?.findMany === 'function') {
        const candidateMedia = await tx.media.findMany({
          where: {
            id: { in: uniqueIds },
            weddingPartyMembers: { none: {} },
            attractions: { none: {} },
            registryItems: { none: {} },
          },
        });
        if (Array.isArray(candidateMedia) && candidateMedia.length > 0) {
          const deletableIds = candidateMedia.map((m: { id: string }) => m.id);
          if (typeof tx.media.deleteMany === 'function') {
            await tx.media.deleteMany({
              where: { id: { in: deletableIds } },
            });
          } else if (typeof tx.media.delete === 'function') {
            for (const mediaId of deletableIds) {
              await tx.media.delete({ where: { id: mediaId } });
            }
          }
          rawDeletedMedia = candidateMedia;
        }
      }

      const parsedDeletedMedia = rawDeletedMedia.map((media) => MediaSchema.parse(media));
      if (parsedDeletedMedia.length > 0) {
        await createBatchAuditSnapshots(
          'Media',
          parsedDeletedMedia.map((media) => ({ deleted: true, ...media })),
          author,
          tx
        );
      }

      return parsedDeletedMedia;
    };

    if (options.tx) {
      const deletedMedia = await runInTx(options.tx);
      if (deletedMedia.length > 0 || deletedLinkedNodeUrls.length > 0) {
        invalidateUploadAccessCacheForUrls([
          ...deletedMedia.map((media) => media.url),
          ...deletedLinkedNodeUrls,
        ]);
        invalidatePhotoPollSnapshotCache();
      }
      return deletedMedia;
    }

    const deletedMedia = await executeInTransaction(this.client, runInTx);
    if (deletedMedia.length > 0 || deletedLinkedNodeUrls.length > 0) {
      invalidateUploadAccessCacheForUrls([
        ...deletedMedia.map((media) => media.url),
        ...deletedLinkedNodeUrls,
      ]);
      invalidatePhotoPollSnapshotCache();
    }
    if (!options.skipStorageCleanup && deletedMedia.length > 0) {
      await unlinkManagedStorageUrls(
        deletedMedia.map((media) => media.url),
        'MediaRepository.deleteMediaBatch'
      );
    }

    return deletedMedia;
  }
}

export const mediaRepository = new MediaRepository();
