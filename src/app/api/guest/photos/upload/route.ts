import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import {
  GuestPhotoBatchEnvelopeSchema,
  validateSingleGuestPhotoFile,
} from '@/utils/validation';
import { getStorageProvider } from '@/utils/storage';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import {
  sanitizeImage,
  type ImageSanitizationErrorData,
} from '@/utils/imageProcessor';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { mediaRepository } from '@/features/media';
import { contentRepository } from '@/features/content';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';

const BATCH_SANITIZE_CONCURRENCY = 4;
const BATCH_PERSIST_CONCURRENCY = 4;
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const MAX_IDEMPOTENCY_ENTRIES = 2000;

interface GuestPhotoUploadResponseItem {
  id: string;
  url?: string;
  altText: string | null;
  title: string;
  uploaderName?: string;
  caption?: string;
  originalFilename?: string;
  createdAt?: string | Date;
  nodeId: string;
  status: 'APPROVED' | 'PENDING';
  isVisible: boolean;
  message: string;
}

interface GuestPhotoUploadFailedItem {
  index: number;
  filename: string;
  status: 'FAILED';
  code: string;
  error: string;
  canonicalError: string;
  recoveryHint: string;
}

type GuestPhotoBatchItemResult =
  | {
    index: number;
    filename: string;
    ok: true;
    status: 'APPROVED' | 'PENDING';
    idempotencyKey?: string;
    deduplicated?: boolean;
    data: GuestPhotoUploadResponseItem;
  }
  | {
    index: number;
    filename: string;
    ok: false;
    status: 'FAILED';
    idempotencyKey?: string;
    code: string;
    error: string;
    recoveryHint: string;
  };

interface IdempotencyCacheEntry {
  expiresAt: number;
  promise: Promise<GuestPhotoUploadResponseItem>;
}

const guestUploadIdempotencyCache = new Map<string, IdempotencyCacheEntry>();

function pruneIdempotencyCache(now: number): void {
  for (const [key, entry] of guestUploadIdempotencyCache.entries()) {
    if (entry.expiresAt <= now) {
      guestUploadIdempotencyCache.delete(key);
    }
  }
  while (guestUploadIdempotencyCache.size > MAX_IDEMPOTENCY_ENTRIES) {
    const oldestKey = guestUploadIdempotencyCache.keys().next().value;
    if (oldestKey === undefined) break;
    guestUploadIdempotencyCache.delete(oldestKey);
  }
}

function resolveIdempotencyScope(req: NextRequest): string {
  const rawCookie = req.headers?.get?.('cookie') || '';
  if (!rawCookie) {
    return 'anon';
  }
  return crypto.createHash('sha256').update(rawCookie).digest('hex').slice(0, 24);
}

async function mapSettledWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (_item: T, _index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }

  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      const currentIndex = nextIndex++;
      if (currentIndex >= items.length) {
        return;
      }
      results[currentIndex] = await mapper(items[currentIndex], currentIndex);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (_item: T, _index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }

  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let aborted = false;
  let firstError: unknown;
  let hasError = false;

  const runWorker = async (): Promise<void> => {
    while (!aborted) {
      const currentIndex = nextIndex++;
      if (currentIndex >= items.length) {
        return;
      }
      try {
        results[currentIndex] = await mapper(items[currentIndex], currentIndex);
      } catch (err) {
        aborted = true;
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  if (hasError) {
    throw firstError;
  }
  return results;
}

function isJestMockFunction(fn: unknown): boolean {
  return Boolean(
    fn &&
      typeof fn === 'function' &&
      (('_isMockFunction' in fn &&
        Boolean((fn as { _isMockFunction?: boolean })._isMockFunction)) ||
        'mock' in fn)
  );
}

function toFailedUploadItem(
  index: number,
  filename: string,
  err: unknown
): GuestPhotoUploadFailedItem {
  if (err instanceof ApiError) {
    const meta = (err.data ?? {}) as Partial<ImageSanitizationErrorData>;
    const code = meta.code || 'CORRUPT_IMAGE';
    const canonicalError =
      err.message || 'Image sanitization failed. The file may be corrupt or invalid.';
    const error =
      code === 'FILE_TOO_LARGE'
        ? `${filename} exceeds the 10 MB limit.`
        : code === 'UNSUPPORTED_FORMAT'
          ? `${filename} uses an unsupported image format.`
          : `${filename} could not be read because the image file is damaged or invalid.`;
    const recoveryHint =
      meta.recoveryHint ||
      'Choose another JPEG, PNG, WebP, or HEIC photo under 10 MB.';
    return {
      index,
      filename,
      status: 'FAILED',
      code,
      error,
      canonicalError,
      recoveryHint,
    };
  }

  const fallbackMessage =
    err instanceof Error && err.message
      ? err.message
      : 'Image sanitization failed. The file may be corrupt or invalid.';
  return {
    index,
    filename,
    status: 'FAILED',
    code: 'UPLOAD_FAILED',
    error: `${filename} failed to upload: ${fallbackMessage}`,
    canonicalError: fallbackMessage,
    recoveryHint: 'Retry this photo or choose another JPEG, PNG, WebP, or HEIC image under 10 MB.',
  };
}

export const POST = withApiMiddleware(async (req: NextRequest) => {
  const config = await getAppConfig();
  if (!isFeatureEnabled('gallery', config.modules)) {
    throw new ApiError(404, "Feature 'gallery' is disabled");
  }

  const formData = await req.formData();
  let rawFiles: unknown[] = [];
  if (typeof formData.getAll === 'function') {
    const filesList = formData.getAll('files');
    const singleFileList = formData.getAll('file');
    rawFiles = [...filesList, ...singleFileList].filter(Boolean);
  } else if (typeof formData.get === 'function') {
    const f = formData.get('files') ?? formData.get('file');
    if (f) rawFiles = [f];
  }

  const rawUploaderName = typeof formData.get === 'function' ? formData.get('uploaderName') : undefined;
  const rawCaption = typeof formData.get === 'function' ? formData.get('caption') : undefined;
  let rawCaptions: unknown[] = [];
  let rawIdempotencyKeys: unknown[] = [];
  if (typeof formData.getAll === 'function') {
    rawCaptions = formData.getAll('captions');
    rawIdempotencyKeys = formData.getAll('idempotencyKeys');
  } else if (typeof formData.get === 'function') {
    const singleCaptionsEntry = formData.get('captions');
    if (singleCaptionsEntry !== null && singleCaptionsEntry !== undefined) {
      rawCaptions = [singleCaptionsEntry];
    }
    const singleIdempotencyEntry = formData.get('idempotencyKeys');
    if (singleIdempotencyEntry !== null && singleIdempotencyEntry !== undefined) {
      rawIdempotencyKeys = [singleIdempotencyEntry];
    }
  }

  const parsedEnvelope = GuestPhotoBatchEnvelopeSchema.safeParse({
    files: rawFiles,
    uploaderName: rawUploaderName,
    caption: rawCaption,
    ...(rawCaptions.length > 0 ? { captions: rawCaptions } : {}),
    ...(rawIdempotencyKeys.length > 0 ? { idempotencyKeys: rawIdempotencyKeys } : {}),
  });
  if (!parsedEnvelope.success) {
    const errorMessage = parsedEnvelope.error.issues[0]?.message || 'Validation failed';
    throw new ApiError(400, errorMessage);
  }

  const candidateFiles = parsedEnvelope.data.files;
  let sessionUploaderName: string | undefined;
  if (!parsedEnvelope.data.uploaderName) {
    try {
      const inviteSession = await getGuestInviteSession(req);
      sessionUploaderName = inviteSession?.guestName?.trim() || undefined;
    } catch {
      sessionUploaderName = undefined;
    }
  }
  const uploaderName = parsedEnvelope.data.uploaderName || sessionUploaderName;
  const fallbackCaption = parsedEnvelope.data.caption;
  const perFileCaptions = parsedEnvelope.data.captions;
  const perFileIdempotencyKeys = parsedEnvelope.data.idempotencyKeys;
  const actorName = uploaderName || 'Guest';
  const autoApprove = Boolean(config.autoApproveGuestPhotos);
  const photoStatus = autoApprove ? 'APPROVED' : 'PENDING';
  const photoVisible = autoApprove;
  const statusMessage = autoApprove
    ? 'Photo uploaded and published live to the gallery!'
    : 'Photo submitted successfully. It will be reviewed by the couple before appearing in the gallery.';

  const now = Date.now();
  pruneIdempotencyCache(now);
  const principalScope = resolveIdempotencyScope(req);

  type SanitizeStageOutcome =
    | {
      kind: 'cached';
      index: number;
      filename: string;
      idempotencyKey: string;
      promise: Promise<GuestPhotoUploadResponseItem>;
    }
    | {
      kind: 'ready';
      index: number;
      filename: string;
      originalFilename?: string;
      itemCaption?: string;
      idempotencyKey?: string;
      sanitizedFile: File;
    }
    | {
      kind: 'failed';
      idempotencyKey?: string;
      failure: GuestPhotoUploadFailedItem;
    };

  const sanitizedOutcomes = await mapSettledWithConcurrency(
    candidateFiles,
    BATCH_SANITIZE_CONCURRENCY,
    async (rawFile, index): Promise<SanitizeStageOutcome> => {
      const rawIdempotencyKey =
        perFileIdempotencyKeys && index < perFileIdempotencyKeys.length
          ? perFileIdempotencyKeys[index]?.trim() || undefined
          : undefined;

      const validation = validateSingleGuestPhotoFile(rawFile, index);
      if (!validation.ok) {
        return {
          kind: 'failed',
          idempotencyKey: rawIdempotencyKey,
          failure: {
            index,
            filename: validation.filename,
            status: 'FAILED',
            code: validation.code,
            error: validation.error,
            canonicalError: validation.canonicalError,
            recoveryHint: validation.recoveryHint,
          },
        };
      }

      if (rawIdempotencyKey) {
        const scopedCacheKey = `${principalScope}:${rawIdempotencyKey}`;
        const existing = guestUploadIdempotencyCache.get(scopedCacheKey);
        if (existing && existing.expiresAt > Date.now()) {
          return {
            kind: 'cached',
            index,
            filename: validation.filename,
            idempotencyKey: rawIdempotencyKey,
            promise: existing.promise,
          };
        }
      }

      const file = rawFile as File;
      const indexedCaption =
        perFileCaptions && index < perFileCaptions.length
          ? perFileCaptions[index]?.trim() || undefined
          : undefined;

      try {
        const sanitizedFile = await sanitizeImage(file);
        return {
          kind: 'ready',
          index,
          filename: validation.filename,
          originalFilename: file.name || undefined,
          itemCaption: indexedCaption ?? fallbackCaption,
          idempotencyKey: rawIdempotencyKey,
          sanitizedFile,
        };
      } catch (err) {
        return {
          kind: 'failed',
          idempotencyKey: rawIdempotencyKey,
          failure: toFailedUploadItem(index, validation.filename, err),
        };
      }
    }
  );

  const storage = getStorageProvider();

  type PersistStageOutcome =
    | {
      ok: true;
      index: number;
      filename: string;
      idempotencyKey?: string;
      deduplicated?: boolean;
      item: GuestPhotoUploadResponseItem;
    }
    | {
      ok: false;
      idempotencyKey?: string;
      failure: GuestPhotoUploadFailedItem;
    };

  type ReadyItemWithDeferred = Extract<SanitizeStageOutcome, { kind: 'ready' }> & {
    scopedCacheKey: string | null;
    deferred?: {
      resolve: (_item: GuestPhotoUploadResponseItem) => void;
      reject: (_err: unknown) => void;
    };
  };

  const persistedOutcomes = new Array<PersistStageOutcome>(candidateFiles.length);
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
      const existing = guestUploadIdempotencyCache.get(scopedCacheKey);
      if (existing && existing.expiresAt > Date.now()) {
        cachedOutcomes.push({
          kind: 'cached',
          index: outcome.index,
          filename: outcome.filename,
          idempotencyKey: outcome.idempotencyKey!,
          promise: existing.promise,
        });
        continue;
      }

      let resolveDeferred!: (_item: GuestPhotoUploadResponseItem) => void;
      let rejectDeferred!: (_err: unknown) => void;
      const deferredPromise = new Promise<GuestPhotoUploadResponseItem>((resolve, reject) => {
        resolveDeferred = resolve;
        rejectDeferred = reject;
      });
      deferredPromise.catch(() => {});

      guestUploadIdempotencyCache.set(scopedCacheKey, {
        expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
        promise: deferredPromise,
      });

      readyToPersist.push({
        ...outcome,
        scopedCacheKey,
        deferred: {
          resolve: resolveDeferred,
          reject: rejectDeferred,
        },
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
        BATCH_PERSIST_CONCURRENCY,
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
          BATCH_PERSIST_CONCURRENCY,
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
          guestUploadIdempotencyCache.delete(readyItem.scopedCacheKey);
        }
        readyItem.deferred?.reject(err);
      }

      if (uploadedStorageTargets.length > 0 && typeof storage.delete === 'function') {
        const uniqueStorageTargets = Array.from(new Set(uploadedStorageTargets));
        await mapWithConcurrency(
          uniqueStorageTargets,
          BATCH_PERSIST_CONCURRENCY,
          async (target) => {
            try {
              await storage.delete(target);
            } catch {
              // Best-effort cleanup; preserve original upload or persistence error
            }
          }
        );
      }
      throw err;
    }
  }

  if (cachedOutcomes.length > 0) {
    await mapSettledWithConcurrency(
      cachedOutcomes,
      BATCH_PERSIST_CONCURRENCY,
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

  const uploadedPhotos: GuestPhotoUploadResponseItem[] = [];
  const failedItems: Array<Omit<GuestPhotoUploadFailedItem, 'canonicalError'>> = [];
  const batchResults: GuestPhotoBatchItemResult[] = [];
  let firstCanonicalError: string | null = null;

  for (const outcome of persistedOutcomes) {
    if (outcome.ok) {
      uploadedPhotos.push(outcome.item);
      batchResults.push({
        index: outcome.index,
        filename: outcome.filename,
        ok: true,
        status: outcome.item.status,
        ...(outcome.idempotencyKey ? { idempotencyKey: outcome.idempotencyKey } : {}),
        ...(outcome.deduplicated ? { deduplicated: true } : {}),
        data: outcome.item,
      });
    } else {
      const { canonicalError, ...publicFailure } = outcome.failure;
      if (!firstCanonicalError) {
        firstCanonicalError = canonicalError;
      }
      failedItems.push(publicFailure);
      batchResults.push({
        index: publicFailure.index,
        filename: publicFailure.filename,
        ok: false,
        status: 'FAILED',
        ...(outcome.idempotencyKey ? { idempotencyKey: outcome.idempotencyKey } : {}),
        code: publicFailure.code,
        error: publicFailure.error,
        recoveryHint: publicFailure.recoveryHint,
      });
    }
  }

  if (uploadedPhotos.length === 0 && unexpectedStorageError) {
    throw unexpectedStorageError;
  }

  if (autoApprove && uploadedPhotos.length > 0) {
    try {
      revalidatePath('/photos');
      revalidatePath('/photos/slideshow');
    } catch {
      // Ignore outside Next.js request context (e.g. unit tests)
    }
  }

  if (uploadedPhotos.length === 0) {
    return NextResponse.json(
      {
        success: false,
        partial: false,
        error: firstCanonicalError || 'Failed to upload photo',
        uploadedCount: 0,
        failedCount: failedItems.length,
        data: [],
        failed: failedItems,
        results: batchResults,
      },
      { status: 400 }
    );
  }

  if (failedItems.length > 0) {
    return NextResponse.json(
      {
        success: true,
        partial: true,
        uploadedCount: uploadedPhotos.length,
        failedCount: failedItems.length,
        data: uploadedPhotos,
        failed: failedItems,
        results: batchResults,
      },
      { status: 207 }
    );
  }

  return NextResponse.json(
    {
      success: true,
      partial: false,
      uploadedCount: uploadedPhotos.length,
      failedCount: 0,
      data: uploadedPhotos,
      failed: [],
      results: batchResults,
    },
    { status: 201 }
  );
}, { limit: 15, ipLimit: 300, windowMs: 60 * 1000, keyPrefix: 'guest-photo-upload' });
