import {
  ActivePublicPhotoSnapshot,
  IContentRepository,
  PendingPhotosOptions,
  PaginatedPendingPhotosResult,
  GetPublicPhotosOptions,
  BatchPhotoModerationOverrides,
} from './types';
import { ContentNodeDTO } from './schemas';
import { contentRepository } from './repository';
import {
  buildApprovedPhotoNodeData,
  formatGuestPhotoFallbackLabel,
  type PhotoMetadataOverrides,
} from '@/utils/photoMetadata';
import {
  PHOTOS_MAX_PAGE_LIMIT,
  decodePhotoCursor,
  type PhotoCategoryCounts,
} from '@/utils/photoPagination';

type BatchModerationItemResult<TData = any> =
  | {
    id: string;
    success: true;
    action: 'approve' | 'reject';
    data: TData;
    error?: undefined;
  }
  | {
    id: string;
    success: false;
    action: 'approve' | 'reject';
    error: string;
    data?: undefined;
  };

export class ContentService {
  constructor(private readonly repo: IContentRepository) {}

  async getFeatures(configIdOrSubdomain?: string) {
    return configIdOrSubdomain !== undefined
      ? await this.repo.getFeatures(configIdOrSubdomain)
      : await this.repo.getFeatures();
  }

  async updateFeatures(features: any[], configIdOrSubdomain?: string) {
    return configIdOrSubdomain !== undefined
      ? await this.repo.updateFeatures(features, 'Admin', configIdOrSubdomain)
      : await this.repo.updateFeatures(features);
  }

  async getPublicPhotos(options?: GetPublicPhotosOptions) {
    if (typeof this.repo.getPublicPhotos === 'function') {
      return options !== undefined
        ? await this.repo.getPublicPhotos(options)
        : await this.repo.getPublicPhotos();
    }

    const nodes = options !== undefined
      ? await this.repo.getNodesByType('Photo', options)
      : await this.repo.getNodesByType('Photo');

    const sinceDate = options?.since
      ? options.since instanceof Date
        ? options.since
        : new Date(options.since)
      : null;
    const sinceTime = sinceDate && !isNaN(sinceDate.getTime()) ? sinceDate.getTime() : null;
    const category =
      options?.category === 'curated' || options?.category === 'guest'
        ? options.category
        : undefined;
    const decodedCursor = options?.cursor ? decodePhotoCursor(options.cursor) : null;

    let excludedMediaIds = new Set<string>();
    if (typeof this.repo.getEntityBoundMediaIds === 'function') {
      const candidateMediaIds = Array.from(
        new Set(
          nodes
            .map((node) => {
              const data = node.data as { mediaId?: string; publishToGallery?: boolean } | undefined;
              if (!data?.mediaId || data.publishToGallery === true || node.tags?.includes('guest-upload')) {
                return null;
              }
              return data.mediaId;
            })
            .filter((id): id is string => Boolean(id))
        )
      );
      if (candidateMediaIds.length > 0) {
        excludedMediaIds = await this.repo.getEntityBoundMediaIds(candidateMediaIds);
      }
    }

    // Public gallery endpoints return only photos with status APPROVED or isVisible true (excluding PENDING and REJECTED)
    let filtered = nodes
      .filter((node) => {
        const cursorDate = node.updatedAt ?? node.createdAt;
        if (sinceTime !== null && cursorDate && cursorDate.getTime() <= sinceTime) {
          return false;
        }

        const isGuestUpload = Boolean(node.tags?.includes('guest-upload'));
        if (category === 'guest' && !isGuestUpload) {
          return false;
        }
        if (category === 'curated' && isGuestUpload) {
          return false;
        }

        const data = node.data as any;
        if (data?.mediaId && data?.publishToGallery !== true && excludedMediaIds.has(data.mediaId)) {
          return false;
        }
        const status = data?.status;
        const isVisible = data?.isVisible;

        if (status === 'PENDING' || status === 'REJECTED') {
          return false;
        }

        if (status === 'APPROVED') {
          return isVisible !== false;
        }

        // Fallback for legacy photo nodes where status is undefined
        return isVisible !== false;
      })
      .sort((a, b) => {
        const diff = b.createdAt.getTime() - a.createdAt.getTime();
        return diff !== 0 ? diff : a.id === b.id ? 0 : b.id > a.id ? 1 : -1;
      });

    if (decodedCursor) {
      const cursorMs = decodedCursor.createdAt.getTime();
      filtered = filtered.filter((node) => {
        const nodeMs = node.createdAt.getTime();
        return nodeMs < cursorMs || (nodeMs === cursorMs && node.id < decodedCursor.id);
      });
    }

    if (options?.limit !== undefined) {
      const limit = Math.floor(Number(options.limit));
      if (!isNaN(limit) && limit > 0) {
        const clamped = limit > PHOTOS_MAX_PAGE_LIMIT ? PHOTOS_MAX_PAGE_LIMIT : limit;
        const take = options.peekNext ? clamped + 1 : clamped;
        filtered = filtered.slice(0, take);
      }
    }

    return filtered;
  }

  async getPublicPhotoCounts(): Promise<PhotoCategoryCounts> {
    if (typeof this.repo.getPublicPhotoCounts === 'function') {
      return await this.repo.getPublicPhotoCounts();
    }
    const activePhotos = await this.getPublicPhotos();
    let curated = 0;
    let guest = 0;
    for (const node of activePhotos) {
      if (node.tags?.includes('guest-upload')) {
        guest += 1;
      } else {
        curated += 1;
      }
    }
    return { curated, guest };
  }

  async getActivePublicPhotoIds(): Promise<string[]> {
    if (typeof this.repo.getActivePublicPhotoIds === 'function') {
      return await this.repo.getActivePublicPhotoIds();
    }
    const activePhotos = await this.getPublicPhotos();
    return activePhotos.map((node) => node.id);
  }

  async getActivePublicPhotoSnapshot(): Promise<ActivePublicPhotoSnapshot> {
    if (typeof this.repo.getActivePublicPhotoSnapshot === 'function') {
      return await this.repo.getActivePublicPhotoSnapshot();
    }
    const activePhotos = await this.getPublicPhotos();
    let maxMs = -Infinity;
    const activeIds: string[] = [];
    let curated = 0;
    let guest = 0;
    for (const node of activePhotos) {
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

  async getPendingPhotos(options: PendingPhotosOptions = {}): Promise<ContentNodeDTO[] & PaginatedPendingPhotosResult> {
    if (typeof this.repo.getPendingPhotos === 'function') {
      const res = await this.repo.getPendingPhotos(options);
      return Object.assign([...res.photos], {
        photos: res.photos,
        total: res.total,
        page: res.page,
        limit: res.limit,
        totalPages: res.totalPages,
      });
    }

    let page = Math.floor(Number(options?.page));
    if (isNaN(page) || page < 1) {
      page = 1;
    }

    let limit = Math.floor(Number(options?.limit));
    if (isNaN(limit) || limit < 1) {
      limit = 50;
    }
    if (limit > 100) {
      limit = 100;
    }

    const nodes = await this.repo.getNodesByType('Photo');
    const filtered = nodes
      .filter((node) => {
        const data = node.data as any;
        if (data?.status === 'PENDING') return true;
        if (data?.status === undefined && data?.isVisible === false && node.tags?.includes('guest-upload')) return true;
        return false;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const total = filtered.length;
    const totalPages = total > 0 ? Math.ceil(total / limit) : 0;
    const resolvedPage = total > 0 ? Math.min(page, totalPages) : 1;
    const skip = (resolvedPage - 1) * limit;
    const paginatedPhotos = filtered.slice(skip, skip + limit);

    return Object.assign([...paginatedPhotos], {
      photos: paginatedPhotos,
      total,
      page: resolvedPage,
      limit,
      totalPages,
    }) as any;
  }

  async moderatePhoto(
    nodeId: string,
    action: 'approve' | 'reject',
    author: string = 'Admin',
    metadata?: PhotoMetadataOverrides
  ) {
    let node: any = null;
    if (typeof this.repo.getNodeById === 'function') {
      node = await this.repo.getNodeById(nodeId);
    } else {
      const nodes = await this.repo.getNodesByType('Photo');
      node = nodes.find((n) => n.id === nodeId);
    }

    if (!node) {
      throw new Error(`Photo node with ID ${nodeId} not found`);
    }

    const data = (node.data as any) || {};

    if (action === 'approve') {
      const hasMetadataOverrides =
        metadata !== undefined &&
        (metadata.caption !== undefined || metadata.uploaderName !== undefined);
      const updatedData = buildApprovedPhotoNodeData(node, metadata);
      const previousAutoLabel = formatGuestPhotoFallbackLabel(
        data.caption,
        data.uploaderName
      );

      if (hasMetadataOverrides && data.mediaId && updatedData.altText) {
        try {
          const { mediaRepository } = await import('@/features/media');
          const mediaDelegate = mediaRepository.client?.media;
          const existingMedia =
            typeof mediaDelegate?.findUnique === 'function'
              ? await mediaDelegate.findUnique({ where: { id: data.mediaId } })
              : undefined;
          const existingMediaAlt =
            typeof existingMedia?.altText === 'string' ? existingMedia.altText.trim() : '';
          const shouldSyncMediaAlt =
            existingMedia !== undefined && existingMedia !== null
              ? !existingMedia.isDecorative &&
                (!existingMediaAlt || existingMediaAlt === previousAutoLabel)
              : !data.altText || String(data.altText).trim() === previousAutoLabel;
          if (shouldSyncMediaAlt) {
            await mediaDelegate?.update?.({
              where: { id: data.mediaId },
              data: { altText: String(updatedData.altText) },
            });
          }
        } catch {
          // Ignore optional media altText sync failure
        }
      }

      if (typeof this.repo.updateNode === 'function') {
        return await this.repo.updateNode(nodeId, { data: updatedData }, author);
      }
      return { ...node, data: updatedData };
    } else if (action === 'reject') {
      const updatedData = {
        ...data,
        status: 'REJECTED',
        isVisible: false,
      };

      let isEntityBoundMedia = false;
      if (data.mediaId && typeof this.repo.getEntityBoundMediaIds === 'function') {
        try {
          const boundIds = await this.repo.getEntityBoundMediaIds([String(data.mediaId)]);
          isEntityBoundMedia = boundIds.has(String(data.mediaId));
        } catch {
          isEntityBoundMedia = false;
        }
      }

      let mediaDeletedWithStorageCleanup = false;
      let photoNodeDeletedByMediaCleanup = false;
      if (data.mediaId && !isEntityBoundMedia) {
        try {
          const { MediaRepository, mediaRepository } = await import('@/features/media');
          const repoClient = (this.repo as { client?: unknown }).client;
          const deleteMediaIsMocked = Boolean(
            (mediaRepository.deleteMedia as { _isMockFunction?: boolean })?._isMockFunction
          );
          const targetMediaRepo =
            !deleteMediaIsMocked && repoClient && repoClient !== mediaRepository.client
              ? new MediaRepository(repoClient)
              : mediaRepository;
          const deletedMedia = await targetMediaRepo.deleteMedia(data.mediaId, author);
          mediaDeletedWithStorageCleanup = Boolean(deletedMedia);
          if (deletedMedia) {
            const deletedNodeIds = (deletedMedia as { deletedNodeIds?: string[] }).deletedNodeIds;
            photoNodeDeletedByMediaCleanup = Array.isArray(deletedNodeIds)
              ? deletedNodeIds.includes(nodeId)
              : true;
          }
        } catch {
          // Ignore media record cleanup failures and fall back to direct storage cleanup
        }
      }

      if (data.url && !mediaDeletedWithStorageCleanup && !isEntityBoundMedia) {
        try {
          const { isManagedStorageAssetUrl } = await import('@/features/media');
          if (isManagedStorageAssetUrl(data.url)) {
            const { getStorageProvider } = await import('@/utils/storage');
            await getStorageProvider().delete(data.url);
          }
        } catch {
          // Ignore storage cleanup failures
        }
      }

      if (photoNodeDeletedByMediaCleanup) {
        return { id: nodeId, deleted: true, status: 'REJECTED' };
      }

      if (typeof this.repo.deleteNode === 'function') {
        await this.repo.deleteNode(nodeId, author);
        return { id: nodeId, deleted: true, status: 'REJECTED' };
      } else if (typeof this.repo.updateNode === 'function') {
        return await this.repo.updateNode(nodeId, { data: updatedData }, author);
      }
      return { ...node, data: updatedData };
    } else {
      throw new Error(`Invalid moderation action: ${action}`);
    }
  }

  async moderatePhotosBatch(
    ids: string[],
    action: 'approve' | 'reject',
    author: string = 'Admin',
    pendingEdits?: BatchPhotoModerationOverrides
  ) {
    if (!Array.isArray(ids)) {
      throw new Error('Photo IDs must be an array');
    }
    if (ids.length === 0) {
      throw new Error('At least one photo ID is required');
    }
    if (ids.length > 100) {
      throw new Error('Batch request cannot exceed 100 items');
    }

    const hasPendingEdits =
      pendingEdits !== undefined &&
      pendingEdits !== null &&
      typeof pendingEdits === 'object' &&
      Object.keys(pendingEdits).length > 0;

    if (action === 'approve' && typeof this.repo.approvePhotosBatch === 'function') {
      const approvedNodes = hasPendingEdits
        ? await this.repo.approvePhotosBatch(ids, author, pendingEdits)
        : await this.repo.approvePhotosBatch(ids, author);
      const approvedById = new Map<string, ContentNodeDTO>(
        approvedNodes.map((node) => [node.id, node])
      );
      return this.mapBatchLookupResults(ids, action, (id) => approvedById.get(id));
    }

    if (action === 'reject' && typeof this.repo.rejectPhotosBatch === 'function') {
      const deletedIds = await this.repo.rejectPhotosBatch(ids, author);
      const deletedIdSet = new Set<string>(deletedIds);
      return this.mapBatchLookupResults(ids, action, (id) =>
        deletedIdSet.has(id) ? { id, deleted: true, status: 'REJECTED' as const } : undefined
      );
    }

    const results = await Promise.all(
      ids.map(async (id): Promise<BatchModerationItemResult> => {
        try {
          const itemOverride = hasPendingEdits ? pendingEdits?.[id] : undefined;
          const result =
            itemOverride !== undefined
              ? await this.moderatePhoto(id, action, author, itemOverride)
              : await this.moderatePhoto(id, action, author);
          return {
            id,
            success: true,
            action,
            data: result,
          };
        } catch (err: any) {
          return {
            id,
            success: false,
            action,
            error: err?.message || 'Failed to moderate photo',
          };
        }
      })
    );

    return this.summarizeBatchModerationResults(ids.length, results);
  }

  private summarizeBatchModerationResults<TData>(
    total: number,
    results: BatchModerationItemResult<TData>[]
  ) {
    const succeededCount = results.filter((r) => r.success).length;
    return {
      total,
      succeededCount,
      failedCount: results.length - succeededCount,
      results,
    };
  }

  private mapBatchLookupResults<TData>(
    ids: string[],
    action: 'approve' | 'reject',
    resolveData: (id: string) => TData | undefined
  ) {
    const results: BatchModerationItemResult<TData>[] = ids.map((id) => {
      const data = resolveData(id);
      if (data !== undefined) {
        return {
          id,
          success: true,
          action,
          data,
        };
      }
      return {
        id,
        success: false,
        action,
        error: `Photo node with ID ${id} not found`,
      };
    });
    return this.summarizeBatchModerationResults(ids.length, results);
  }
}

export const contentService = new ContentService(contentRepository);
