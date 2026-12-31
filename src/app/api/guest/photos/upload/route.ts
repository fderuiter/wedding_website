import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { GuestPhotoBatchEnvelopeSchema } from '@/utils/validation';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { pruneIdempotencyCache, resolveIdempotencyScope } from './idempotencyCache';
import { sanitizeGuestPhotoBatch } from './sanitizeStage';
import { persistGuestPhotoBatch } from './persistStage';
import type {
  GuestPhotoBatchItemResult,
  GuestPhotoUploadFailedItem,
  GuestPhotoUploadResponseItem,
} from './types';

const BATCH_SANITIZE_CONCURRENCY = 4;
const BATCH_PERSIST_CONCURRENCY = 4;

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

  pruneIdempotencyCache(Date.now());
  const principalScope = resolveIdempotencyScope(req);

  const sanitizedOutcomes = await sanitizeGuestPhotoBatch({
    candidateFiles,
    concurrency: BATCH_SANITIZE_CONCURRENCY,
    principalScope,
    fallbackCaption,
    perFileCaptions,
    perFileIdempotencyKeys,
  });

  const { persistedOutcomes, unexpectedStorageError } = await persistGuestPhotoBatch({
    sanitizedOutcomes,
    totalCount: candidateFiles.length,
    concurrency: BATCH_PERSIST_CONCURRENCY,
    principalScope,
    uploaderName,
    actorName,
    autoApprove,
    photoStatus,
    photoVisible,
    statusMessage,
  });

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
    return apiJson(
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

  return apiJson(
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
