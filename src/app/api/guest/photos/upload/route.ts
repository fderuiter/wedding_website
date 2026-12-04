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

function toFailedUploadItem(
  index: number,
  filename: string,
  err: unknown
): GuestPhotoUploadFailedItem {
  if (err instanceof ApiError) {
    const meta = (err.data ?? {}) as Partial<ImageSanitizationErrorData>;
    const code = meta.code || 'CORRUPT_IMAGE';
    const canonicalError = err.message || 'Image sanitization failed. The file may be corrupt or invalid.';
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

  let unexpectedStorageError: unknown = null;

  const persistedOutcomes = await mapSettledWithConcurrency(
    sanitizedOutcomes,
    BATCH_PERSIST_CONCURRENCY,
    async (outcome): Promise<PersistStageOutcome> => {
      if (outcome.kind === 'failed') {
        return {
          ok: false,
          idempotencyKey: outcome.idempotencyKey,
          failure: outcome.failure,
        };
      }

      if (outcome.kind === 'cached') {
        try {
          const cachedItem = await outcome.promise;
          return {
            ok: true,
            index: outcome.index,
            filename: outcome.filename,
            idempotencyKey: outcome.idempotencyKey,
            deduplicated: true,
            item: cachedItem,
          };
        } catch (err) {
          return {
            ok: false,
            idempotencyKey: outcome.idempotencyKey,
            failure: toFailedUploadItem(outcome.index, outcome.filename, err),
          };
        }
      }

      const persistSingle = async (): Promise<GuestPhotoUploadResponseItem> => {
        const publicTitle =
          outcome.itemCaption || (uploaderName ? `Photo by ${uploaderName}` : 'Guest Photo');
        const storageResult = await storage.upload(outcome.sanitizedFile, {
          folder: 'uploads/photos',
        });

        const media = await mediaRepository.createMedia(
          {
            url: storageResult.url,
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
              url: storageResult.url,
              ...(autoApprove
                ? { isVisible: true, status: 'APPROVED' as const }
                : { isVisible: false, status: 'PENDING' as const }),
              title: publicTitle,
              altText: publicTitle,
              mediaId: media.id,
              ...(uploaderName ? { uploaderName } : {}),
              ...(outcome.itemCaption ? { caption: outcome.itemCaption } : {}),
              ...(outcome.originalFilename ? { originalFilename: outcome.originalFilename } : {}),
            },
          },
          actorName
        );

        return {
          id: media.id,
          ...(autoApprove ? { url: storageResult.url } : {}),
          altText: media.altText,
          title: publicTitle,
          ...(uploaderName ? { uploaderName } : {}),
          ...(outcome.itemCaption ? { caption: outcome.itemCaption } : {}),
          ...(outcome.originalFilename ? { originalFilename: outcome.originalFilename } : {}),
          createdAt: media.createdAt,
          nodeId: photoNode.id,
          status: photoStatus,
          isVisible: photoVisible,
          message: statusMessage,
        };
      };

      const scopedCacheKey = outcome.idempotencyKey
        ? `${principalScope}:${outcome.idempotencyKey}`
        : null;

      if (scopedCacheKey) {
        const existing = guestUploadIdempotencyCache.get(scopedCacheKey);
        if (existing && existing.expiresAt > Date.now()) {
          const deduplicatedItem = await existing.promise;
          return {
            ok: true,
            index: outcome.index,
            filename: outcome.filename,
            idempotencyKey: outcome.idempotencyKey,
            deduplicated: true,
            item: deduplicatedItem,
          };
        }
      }

      const persistPromise = persistSingle();
      if (scopedCacheKey) {
        guestUploadIdempotencyCache.set(scopedCacheKey, {
          expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
          promise: persistPromise,
        });
      }

      try {
        const item = await persistPromise;
        return {
          ok: true,
          index: outcome.index,
          filename: outcome.filename,
          idempotencyKey: outcome.idempotencyKey,
          item,
        };
      } catch (err) {
        if (scopedCacheKey) {
          guestUploadIdempotencyCache.delete(scopedCacheKey);
        }
        if (!(err instanceof ApiError)) {
          unexpectedStorageError = unexpectedStorageError ?? err;
        }
        return {
          ok: false,
          idempotencyKey: outcome.idempotencyKey,
          failure: toFailedUploadItem(outcome.index, outcome.filename, err),
        };
      }
    }
  );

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
