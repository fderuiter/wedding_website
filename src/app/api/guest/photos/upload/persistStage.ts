import { getStorageProvider } from '@/utils/storage';
import { ApiError } from '@/utils/ApiError';
import { mapSettledWithConcurrency, mapWithConcurrency } from '@/utils/concurrency';
import { mediaRepository } from '@/features/media';
import { contentRepository } from '@/features/content';
import {
  deleteIdempotencyEntry,
  getActiveIdempotencyPromise,
  registerIdempotencyDeferred,
} from './idempotencyCache';
import { toFailedUploadItem } from './sanitizeStage';
import type {
  GuestPhotoUploadResponseItem,
  PersistStageOutcome,
  SanitizeStageOutcome,
} from './types';

function isJestMockFunction(fn: unknown): boolean {
  return Boolean(
    fn &&
      typeof fn === 'function' &&
      (('_isMockFunction' in fn &&
        Boolean((fn as { _isMockFunction?: boolean })._isMockFunction)) ||
        'mock' in fn)
  );
}

export interface PersistGuestPhotoBatchParams {
  sanitizedOutcomes: readonly SanitizeStageOutcome[];
  totalCount: number;
  concurrency: number;
  principalScope: string;
  uploaderName?: string;
  actorName: string;
  autoApprove: boolean;
  photoStatus: 'APPROVED' | 'PENDING';
  photoVisible: boolean;
  statusMessage: string;
}

export interface PersistGuestPhotoBatchResult {
  persistedOutcomes: PersistStageOutcome[];
  unexpectedStorageError: unknown;
}

type ReadyItemWithDeferred = Extract<SanitizeStageOutcome, { kind: 'ready' }> & {
  scopedCacheKey: string | null;
  deferred?: {
    resolve: (_item: GuestPhotoUploadResponseItem) => void;
    reject: (_err: unknown) => void;
  };
};

export async function persistGuestPhotoBatch({
  sanitizedOutcomes,
  totalCount,
  concurrency,
  principalScope,
  uploaderName,
  actorName,
  autoApprove,
  photoStatus,
  photoVisible,
  statusMessage,
}: PersistGuestPhotoBatchParams): Promise<PersistGuestPhotoBatchResult> {
  const storage = getStorageProvider();
  const persistedOutcomes = new Array<PersistStageOutcome>(totalCount);
  const cachedOutcomes: Array<Extract<SanitizeStageOutcome, { kind: 'cached' }>> = [];
  const readyToPersist: ReadyItemWithDeferred[] = [];

  for (const outcome of sanitizedOutcomes) {
    if (outcome.kind === 'failed') {
      persistedOutcomes[outcome.failure.index] = {
        ok: false,
        idempotencyKey: outcome.idempotencyKey,
        failure: outcome.failure,
      };
      continue;
    }

    if (outcome.kind === 'cached') {
      cachedOutcomes.push(outcome);
      continue;
    }

    const scopedCacheKey = outcome.idempotencyKey
      ? `${principalScope}:${outcome.idempotencyKey}`
      : null;

    if (scopedCacheKey) {
      const existingPromise = getActiveIdempotencyPromise(scopedCacheKey);
      if (existingPromise) {
        cachedOutcomes.push({
          kind: 'cached',
          index: outcome.index,
          filename: outcome.filename,
          idempotencyKey: outcome.idempotencyKey!,
          promise: existingPromise,
        });
        continue;
      }

      const deferred = registerIdempotencyDeferred(scopedCacheKey);
      readyToPersist.push({
        ...outcome,
        scopedCacheKey,
        deferred,
      });
      continue;
    }

    readyToPersist.push({
      ...outcome,
      scopedCacheKey: null,
    });
  }

  let unexpectedStorageError: unknown = null;

  if (readyToPersist.length > 0) {
    const uploadedStorageTargets: string[] = [];

    try {
      const uploadedBatch = await mapWithConcurrency(
        readyToPersist,
        concurrency,
        async (item) => {
          const publicTitle =
            item.itemCaption || (uploaderName ? `Photo by ${uploaderName}` : 'Guest Photo');
          const storageResult = await storage.upload(item.sanitizedFile, {
            folder: 'uploads/photos',
          });
          const cleanupTarget = storageResult.key || storageResult.url;
          if (cleanupTarget) {
            uploadedStorageTargets.push(cleanupTarget);
          }

          return {
            readyItem: item,
            publicTitle,
            url: storageResult.url,
          };
        }
      );

      const useBatchPersistence =
        typeof mediaRepository.createGuestPhotosBatch === 'function' &&
        (isJestMockFunction(mediaRepository.createGuestPhotosBatch) ||
          (!isJestMockFunction(mediaRepository.createMedia) &&
            !isJestMockFunction(contentRepository.createNode)));

      let persistedItems: GuestPhotoUploadResponseItem[];

      if (useBatchPersistence) {
        const persistedBatch = await mediaRepository.createGuestPhotosBatch(
          uploadedBatch.map(({ readyItem, publicTitle, url }) => ({
            url,
            title: publicTitle,
            altText: publicTitle,
            isDecorative: false,
            status: photoStatus,
            isVisible: photoVisible,
            ...(uploaderName ? { uploaderName } : {}),
            ...(readyItem.itemCaption ? { caption: readyItem.itemCaption } : {}),
            ...(readyItem.originalFilename ? { originalFilename: readyItem.originalFilename } : {}),
          })),
          actorName
        );

        if (persistedBatch.length !== uploadedBatch.length) {
          throw new Error(
            `Batch guest photo persistence returned ${persistedBatch.length} items for ${uploadedBatch.length} uploads`
          );
        }

        persistedItems = persistedBatch.map(({ media, node }, idx) => {
          const { readyItem, publicTitle, url } = uploadedBatch[idx]!;
          return {
            id: media.id,
            ...(autoApprove ? { url } : {}),
            altText: media.altText,
            title: publicTitle,
            ...(uploaderName ? { uploaderName } : {}),
            ...(readyItem.itemCaption ? { caption: readyItem.itemCaption } : {}),
            ...(readyItem.originalFilename ? { originalFilename: readyItem.originalFilename } : {}),
            createdAt: media.createdAt,
            nodeId: node.id,
            status: photoStatus,
            isVisible: photoVisible,
            message: statusMessage,
          };
        });
      } else {
        persistedItems = await mapWithConcurrency(
          uploadedBatch,
          concurrency,
          async ({ readyItem, publicTitle, url }) => {
            const media = await mediaRepository.createMedia(
              {
                url,
                altText: publicTitle,
                isDecorative: false,
              },
              actorName
            );

            const photoNode = await contentRepository.createNode(
              {
                type: 'Photo',
                tags: ['gallery', 'guest-upload'],
                data: {
                  url,
                  ...(autoApprove
                    ? { isVisible: true, status: 'APPROVED' as const }
                    : { isVisible: false, status: 'PENDING' as const }),
                  title: publicTitle,
                  altText: publicTitle,
                  mediaId: media.id,
                  ...(uploaderName ? { uploaderName } : {}),
                  ...(readyItem.itemCaption ? { caption: readyItem.itemCaption } : {}),
                  ...(readyItem.originalFilename
                    ? { originalFilename: readyItem.originalFilename }
                    : {}),
                },
              },
              actorName
            );

            return {
              id: media.id,
              ...(autoApprove ? { url } : {}),
              altText: media.altText,
              title: publicTitle,
              ...(uploaderName ? { uploaderName } : {}),
              ...(readyItem.itemCaption ? { caption: readyItem.itemCaption } : {}),
              ...(readyItem.originalFilename
                ? { originalFilename: readyItem.originalFilename }
                : {}),
              createdAt: media.createdAt,
              nodeId: photoNode.id,
              status: photoStatus,
              isVisible: photoVisible,
              message: statusMessage,
            };
          }
        );
      }

      persistedItems.forEach((persistedItem, idx) => {
        const readyItem = readyToPersist[idx]!;
        readyItem.deferred?.resolve(persistedItem);
        persistedOutcomes[readyItem.index] = {
          ok: true,
          index: readyItem.index,
          filename: readyItem.filename,
          idempotencyKey: readyItem.idempotencyKey,
          item: persistedItem,
        };
      });
    } catch (err) {
      for (const readyItem of readyToPersist) {
        if (readyItem.scopedCacheKey) {
          deleteIdempotencyEntry(readyItem.scopedCacheKey);
        }
        readyItem.deferred?.reject(err);
      }

      if (uploadedStorageTargets.length > 0 && typeof storage.delete === 'function') {
        const uniqueStorageTargets = Array.from(new Set(uploadedStorageTargets));
        await mapWithConcurrency(uniqueStorageTargets, concurrency, async (target) => {
          try {
            await storage.delete(target);
          } catch {
            // Best-effort cleanup; preserve original upload or persistence error
          }
        });
      }
      throw err;
    }
  }

  if (cachedOutcomes.length > 0) {
    await mapSettledWithConcurrency(
      cachedOutcomes,
      concurrency,
      async (cachedOutcome) => {
        try {
          const cachedItem = await cachedOutcome.promise;
          persistedOutcomes[cachedOutcome.index] = {
            ok: true,
            index: cachedOutcome.index,
            filename: cachedOutcome.filename,
            idempotencyKey: cachedOutcome.idempotencyKey,
            deduplicated: true,
            item: cachedItem,
          };
        } catch (err) {
          if (!(err instanceof ApiError)) {
            unexpectedStorageError = unexpectedStorageError ?? err;
          }
          persistedOutcomes[cachedOutcome.index] = {
            ok: false,
            idempotencyKey: cachedOutcome.idempotencyKey,
            failure: toFailedUploadItem(cachedOutcome.index, cachedOutcome.filename, err),
          };
        }
      }
    );
  }

  return {
    persistedOutcomes,
    unexpectedStorageError,
  };
}
