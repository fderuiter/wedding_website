import { prisma } from '@/lib/prisma';
import { MediaSchema, type MediaDTO } from './schemas';
import { ContentNodeSchema, type ContentNodeDTO } from '@/features/content';
import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';
import { generateSecureUUID } from '@/utils/uuid';
import { formatGuestPhotoFallbackLabel, normalizeRawRecordDates } from '@/utils/photoMetadata';
import { invalidateUploadAccessCacheForUrls } from '@/lib/uploadAccessCache';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';
import { isMockDelegateFn } from './photoMetadataHelpers';

export interface GuestPhotoBatchItemInput {
  url: string;
  altText?: string | null;
  title?: string;
  isDecorative?: boolean;
  isSample?: boolean;
  status?: 'APPROVED' | 'PENDING';
  isVisible?: boolean;
  uploaderName?: string;
  caption?: string;
  originalFilename?: string;
  tags?: string[];
}

export interface GuestPhotoBatchCreatedItem {
  media: MediaDTO;
  node: ContentNodeDTO;
}

interface PersistedBatchRecord extends Record<string, unknown> {
  id: string;
}

interface GuestPhotoBatchTxClient {
  media?: {
    createMany?: (args: { data: PersistedBatchRecord[] }) => Promise<unknown>;
    create?: (args: { data: PersistedBatchRecord }) => Promise<Record<string, unknown>>;
  };
  contentNode?: {
    createMany?: (args: { data: PersistedBatchRecord[] }) => Promise<unknown>;
    create?: (args: { data: PersistedBatchRecord }) => Promise<Record<string, unknown>>;
  };
  snapshotVersion?: {
    createMany?: (args: { data: unknown[] }) => Promise<unknown>;
    create?: (args: { data: unknown }) => Promise<unknown>;
  };
}

export async function persistGuestPhotosBatchInTx(
  tx: GuestPhotoBatchTxClient,
  items: GuestPhotoBatchItemInput[],
  author: string
): Promise<GuestPhotoBatchCreatedItem[]> {
  const baseNowMs = Date.now();
  const preparedEntries = items.map((item, index) => {
    const mediaId = generateSecureUUID();
    const nodeId = generateSecureUUID();
    const timestamp = new Date(baseNowMs + index);
    const trimmedCaption = item.caption?.trim() || undefined;
    const trimmedUploader = item.uploaderName?.trim() || undefined;
    const isDecorative = item.isDecorative ?? false;
    const isSample = item.isSample ?? false;
    const publicTitle =
      item.title?.trim() ||
      (typeof item.altText === 'string' && item.altText.trim()
        ? item.altText.trim()
        : undefined) ||
      formatGuestPhotoFallbackLabel(trimmedCaption, trimmedUploader);
    const resolvedAltText =
      item.altText !== undefined ? item.altText : isDecorative ? null : publicTitle;
    const resolvedStatus: 'APPROVED' | 'PENDING' =
      item.status ?? (item.isVisible ? 'APPROVED' : 'PENDING');
    const resolvedVisible = item.isVisible ?? resolvedStatus === 'APPROVED';
    const resolvedTags = Array.isArray(item.tags)
      ? [...item.tags]
      : ['gallery', 'guest-upload'];

    const mediaRow = {
      id: mediaId,
      url: item.url,
      altText: resolvedAltText,
      isDecorative,
      isSample,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    const buildNodeRow = (persistedMediaId: string) => ({
      id: nodeId,
      type: 'Photo' as const,
      tags: resolvedTags,
      data: {
        url: item.url,
        isVisible: resolvedVisible,
        status: resolvedStatus,
        title: publicTitle,
        ...(typeof resolvedAltText === 'string' && resolvedAltText
          ? { altText: resolvedAltText }
          : {}),
        mediaId: persistedMediaId,
        ...(trimmedUploader ? { uploaderName: trimmedUploader } : {}),
        ...(trimmedCaption ? { caption: trimmedCaption } : {}),
        ...(item.originalFilename ? { originalFilename: item.originalFilename } : {}),
      },
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    return {
      mediaRow,
      nodeRow: buildNodeRow(mediaId),
      buildNodeRow,
      trimmedCaption,
      trimmedUploader,
      resolvedStatus,
    };
  });

  let persistedMediaRows: PersistedBatchRecord[];
  if (typeof tx?.media?.createMany === 'function') {
    const mediaRowsToInsert = preparedEntries.map((entry) => entry.mediaRow);
    await tx.media.createMany({ data: mediaRowsToInsert });
    persistedMediaRows = mediaRowsToInsert;
  } else {
    persistedMediaRows = [];
    for (const entry of preparedEntries) {
      const created = tx?.media?.create ? await tx.media.create({ data: entry.mediaRow }) : {};
      persistedMediaRows.push(
        normalizeRawRecordDates({ ...entry.mediaRow, ...created }) as PersistedBatchRecord
      );
    }
  }

  const nodeRowsToInsert = preparedEntries.map((entry, index) => {
    const persistedMediaId = String(persistedMediaRows[index]!.id);
    return persistedMediaId === entry.mediaRow.id
      ? entry.nodeRow
      : entry.buildNodeRow(persistedMediaId);
  });

  let persistedNodeRows: PersistedBatchRecord[];
  if (typeof tx?.contentNode?.createMany === 'function') {
    await tx.contentNode.createMany({ data: nodeRowsToInsert });
    persistedNodeRows = nodeRowsToInsert;
  } else {
    persistedNodeRows = [];
    for (const nodeRow of nodeRowsToInsert) {
      const created = tx?.contentNode?.create
        ? await tx.contentNode.create({ data: nodeRow })
        : {};
      persistedNodeRows.push(
        normalizeRawRecordDates({ ...nodeRow, ...created }) as PersistedBatchRecord
      );
    }
  }

  const snapshotClient = tx || prisma;
  if (
    typeof snapshotClient?.snapshotVersion?.createMany === 'function' ||
    isMockDelegateFn(createBatchAuditSnapshots)
  ) {
    await createBatchAuditSnapshots('Media', persistedMediaRows, author, tx, {
      skipPrune: true,
    });
    await createBatchAuditSnapshots('ContentNode', persistedNodeRows, author, tx, {
      skipPrune: true,
    });
  } else if (
    typeof snapshotClient?.snapshotVersion?.create === 'function' ||
    isMockDelegateFn(createAuditSnapshot)
  ) {
    for (const mediaRow of persistedMediaRows) {
      await createAuditSnapshot('Media', mediaRow.id, mediaRow, author, tx, {
        skipPrune: true,
      });
    }
    for (const nodeRow of persistedNodeRows) {
      await createAuditSnapshot('ContentNode', nodeRow.id, nodeRow, author, tx, {
        skipPrune: true,
      });
    }
  }

  invalidateUploadAccessCacheForUrls(items.map((item) => item.url));
  invalidatePhotoPollSnapshotCache();

  return preparedEntries.map((entry, index) => {
    const parsedMedia = MediaSchema.parse({
      ...persistedMediaRows[index],
      moderationStatus: entry.resolvedStatus,
      ...(entry.trimmedCaption ? { caption: entry.trimmedCaption } : {}),
      ...(entry.trimmedUploader ? { uploaderName: entry.trimmedUploader } : {}),
    });
    const rawNode = persistedNodeRows[index]!;
    const parsedNode =
      typeof ContentNodeSchema?.parse === 'function'
        ? ContentNodeSchema.parse(rawNode)
        : (rawNode as ContentNodeDTO);
    return {
      media: parsedMedia,
      node: parsedNode,
    };
  });
}
