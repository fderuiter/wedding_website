import { ContentNodeDTO, AppConfigDTO } from './schemas';
import type { PhotoCategoryCounts, PhotoCategoryFilter } from '@/utils/photoPagination';

export interface PendingPhotosOptions {
  page?: number;
  limit?: number;
}

export interface PaginatedPendingPhotosResult {
  photos: ContentNodeDTO[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface ActivePublicPhotoSnapshot {
  activeIds: string[];
  maxUpdatedAt: Date | null;
  counts?: PhotoCategoryCounts;
}

export interface GetNodesByTypeOptions {
  since?: Date | string;
  limit?: number;
}

export interface GetPublicPhotosOptions extends GetNodesByTypeOptions {
  cursor?: string;
  category?: PhotoCategoryFilter;
  peekNext?: boolean;
}

interface PhotoModerationMetadataOverride {
  caption?: string;
  uploaderName?: string;
}

export type BatchPhotoModerationOverrides = Record<string, PhotoModerationMetadataOverride>;

export interface IContentRepository {
  getFeatures(configIdOrSubdomain?: string): Promise<any[]>;
  updateFeatures(features: any[], author?: string, configIdOrSubdomain?: string): Promise<AppConfigDTO>;
  getNodesByType(type: string, options?: GetNodesByTypeOptions): Promise<ContentNodeDTO[]>;
  getPublicPhotos?(options?: GetPublicPhotosOptions): Promise<ContentNodeDTO[]>;
  getPublicPhotoCounts?(): Promise<PhotoCategoryCounts>;
  getActivePublicPhotoIds?(): Promise<string[]>;
  getActivePublicPhotoSnapshot?(): Promise<ActivePublicPhotoSnapshot>;
  getNodeById?(id: string): Promise<ContentNodeDTO | null>;
  createNode?(data: { type: string; tags?: string[]; data: any }, author?: string): Promise<ContentNodeDTO>;
  updateNode?(id: string, data: { tags?: string[]; data?: any }, author?: string): Promise<ContentNodeDTO>;
  deleteNode?(id: string, author?: string): Promise<void>;
  getPendingPhotos?(options?: PendingPhotosOptions): Promise<PaginatedPendingPhotosResult>;
  getEntityBoundMediaIds?(mediaIds: string[], client?: unknown): Promise<Set<string>>;
  approvePhotosBatch?(
    ids: string[],
    author?: string,
    pendingEdits?: BatchPhotoModerationOverrides
  ): Promise<ContentNodeDTO[]>;
  rejectPhotosBatch?(ids: string[], author?: string): Promise<string[]>;
}

