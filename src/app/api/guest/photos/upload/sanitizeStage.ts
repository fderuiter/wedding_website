import { validateSingleGuestPhotoFile } from '@/utils/validation';
import { ApiError } from '@/utils/ApiError';
import {
  sanitizeImage,
  type ImageSanitizationErrorData,
} from '@/utils/imageProcessor';
import { mapSettledWithConcurrency } from '@/utils/concurrency';
import { getActiveIdempotencyPromise } from './idempotencyCache';
import type { GuestPhotoUploadFailedItem, SanitizeStageOutcome } from './types';

export function toFailedUploadItem(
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

export interface SanitizeGuestPhotoBatchParams {
  candidateFiles: readonly unknown[];
  concurrency: number;
  principalScope: string;
  fallbackCaption?: string;
  perFileCaptions?: readonly string[];
  perFileIdempotencyKeys?: readonly string[];
}

export async function sanitizeGuestPhotoBatch({
  candidateFiles,
  concurrency,
  principalScope,
  fallbackCaption,
  perFileCaptions,
  perFileIdempotencyKeys,
}: SanitizeGuestPhotoBatchParams): Promise<SanitizeStageOutcome[]> {
  return mapSettledWithConcurrency(
    candidateFiles,
    concurrency,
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
        const existingPromise = getActiveIdempotencyPromise(scopedCacheKey);
        if (existingPromise) {
          return {
            kind: 'cached',
            index,
            filename: validation.filename,
            idempotencyKey: rawIdempotencyKey,
            promise: existingPromise,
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
}
