'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { FormGroup, Input, Label } from '@/components/ui/forms';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import {
  UploadAlert,
  UploadProgressBar,
  UploadStatusNotice,
} from '@/components/ui/UploadStatus';
import {
  MAX_GUEST_PHOTO_SIZE,
  GUEST_PHOTO_ACCEPTED_TYPES,
  GUEST_PHOTO_ALLOWED_EXTENSIONS,
  getFileExtension,
  isHeicExtension,
} from '@/utils/guestPhotoValidation';
import { withBasePath } from '@/lib/basePath';

const MAX_CONCURRENT_UPLOADS = 2;
const MAX_FILES_PER_BATCH = 10;
const GUEST_PENDING_UPLOAD_RECEIPTS_KEY = 'wedding_guest_pending_uploads_v1';
const MAX_STORED_PENDING_RECEIPTS = 50;
const PERMANENT_SERVER_ERROR_CODES = new Set([
  'FILE_TOO_LARGE',
  'UNSUPPORTED_FORMAT',
  'CORRUPT_IMAGE',
]);

export interface PendingUploadReceipt {
  id: string;
  nodeId?: string;
  mediaId?: string;
  filename: string;
  size: number;
  caption?: string;
  uploaderName?: string;
  formatLabel?: string;
  isHeic?: boolean;
  createdAt: string;
}

export interface UploadedPhoto {
  id: string;
  url?: string;
  title?: string;
  altText?: string | null;
  uploaderName?: string;
  caption?: string;
  createdAt?: string | Date;
  nodeId?: string;
  status?: 'PENDING' | 'APPROVED' | 'REJECTED';
  isVisible?: boolean;
}

interface BatchUploadItemResult {
  index?: number;
  filename?: string;
  ok?: boolean;
  status?: 'APPROVED' | 'PENDING' | 'FAILED' | 'uploaded' | 'failed';
  data?: UploadedPhoto;
  photo?: UploadedPhoto;
  code?: string;
  error?: string;
  recoveryHint?: string;
}

export interface UploadStatus {
  id: string;
  idempotencyKey?: string;
  nodeId?: string;
  mediaId?: string;
  filename: string;
  size: number;
  progress: number;
  status: 'staged' | 'pending' | 'uploading' | 'success' | 'error';
  retryable?: boolean;
  errorKind?: 'validation' | 'server_validation' | 'transient';
  errorMessage?: string;
  recoveryHint?: string;
  url?: string;
  previewUrl?: string;
  isHeic?: boolean;
  previewFailed?: boolean;
  formatLabel?: string;
  file?: File;
  order?: number;
  uploaderName?: string;
  caption?: string;
  publishedLive?: boolean;
  isRestoredReceipt?: boolean;
}

interface ActiveBatchState {
  controller: AbortController;
  itemIds: Set<string>;
}

export interface GuestUploadQueueSummary {
  totalCount: number;
  sessionTotalCount: number;
  stagedCount: number;
  stagedBatchCount: number;
  stagedCaptionCount: number;
  pendingCount: number;
  uploadingCount: number;
  activeCount: number;
  completedCount: number;
  sessionCompletedCount: number;
  publishedLiveCount: number;
  pendingReviewCount: number;
  errorCount: number;
  retryableFailedCount: number;
  progressPercent: number;
  uploaderName: string;
}

interface GuestPhotoDropzoneProps {
  onUploadSuccess?: (photo: UploadedPhoto) => void;
  onQueueSummaryChange?: (summary: GuestUploadQueueSummary) => void;
  defaultUploaderName?: string;
  dropzoneRef?: React.Ref<HTMLDivElement>;
  className?: string;
  approvedPhotoIds?: ReadonlySet<string> | readonly string[];
}

function generateClientIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;
}

function readPendingReceiptsFromStorage(): PendingUploadReceipt[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(GUEST_PENDING_UPLOAD_RECEIPTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is PendingUploadReceipt =>
        Boolean(
          entry &&
            typeof entry === 'object' &&
            typeof (entry as PendingUploadReceipt).id === 'string' &&
            typeof (entry as PendingUploadReceipt).filename === 'string' &&
            typeof (entry as PendingUploadReceipt).size === 'number'
        )
    );
  } catch {
    return [];
  }
}

function writePendingReceiptsToStorage(receipts: PendingUploadReceipt[]): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    if (receipts.length === 0) {
      window.localStorage.removeItem(GUEST_PENDING_UPLOAD_RECEIPTS_KEY);
      return;
    }
    window.localStorage.setItem(
      GUEST_PENDING_UPLOAD_RECEIPTS_KEY,
      JSON.stringify(receipts.slice(0, MAX_STORED_PENDING_RECEIPTS))
    );
  } catch {
    // Ignore storage quota or private-browsing write failures
  }
}

function hasApprovedPhotoId(
  approvedPhotoIds: ReadonlySet<string> | readonly string[] | undefined,
  candidateId: string | undefined
): boolean {
  if (!candidateId || !approvedPhotoIds) return false;
  if (Array.isArray(approvedPhotoIds)) {
    return approvedPhotoIds.includes(candidateId);
  }
  const setCandidate = approvedPhotoIds as ReadonlySet<string>;
  return typeof setCandidate.has === 'function' ? setCandidate.has(candidateId) : false;
}

function getApprovedPhotoIdCount(
  approvedPhotoIds: ReadonlySet<string> | readonly string[] | undefined
): number {
  if (!approvedPhotoIds) return 0;
  if (Array.isArray(approvedPhotoIds)) return approvedPhotoIds.length;
  return (approvedPhotoIds as ReadonlySet<string>).size ?? 0;
}

function isReceiptModeratedApproved(
  item: { nodeId?: string; mediaId?: string },
  approvedPhotoIds?: ReadonlySet<string> | readonly string[]
): boolean {
  if (getApprovedPhotoIdCount(approvedPhotoIds) === 0) return false;
  if (hasApprovedPhotoId(approvedPhotoIds, item.nodeId)) return true;
  if (hasApprovedPhotoId(approvedPhotoIds, item.mediaId)) return true;
  return false;
}

function resolveFormatLabel(filename: string): string {
  const ext = getFileExtension(filename).replace(/^\./, '').toUpperCase();
  if (!ext) return 'IMG';
  if (ext === 'JPEG') return 'JPG';
  if (ext === 'HEIF') return 'HEIC';
  return ext;
}

function isItemRetryable(item: UploadStatus): boolean {
  return Boolean(item.file && item.retryable !== false);
}

interface UploadResponsePayload {
  success?: boolean;
  error?: string;
  code?: string;
  data?: UploadedPhoto | UploadedPhoto[];
  results?: BatchUploadItemResult[];
}

type ParsedUploadResponse =
  | {
    ok: true;
    payload: UploadResponsePayload;
  }
  | {
    ok: false;
    retryable: boolean;
    errorKind: 'server_validation' | 'transient';
    errorMessage: string;
    recoveryHint: string;
  };

function mapHttpStatusFallbackError(status: number): Omit<Extract<ParsedUploadResponse, { ok: false }>, 'ok'> {
  if (status === 413) {
    return {
      retryable: false,
      errorKind: 'server_validation',
      errorMessage: 'This photo exceeds the server 10 MB upload limit.',
      recoveryHint:
        'Export or resize the photo under 10 MB, or choose another JPEG, PNG, WebP, or HEIC image.',
    };
  }
  if (status === 429) {
    return {
      retryable: true,
      errorKind: 'transient',
      errorMessage: 'Too many uploads right now. Your photo was not lost.',
      recoveryHint: 'Wait a moment and select Retry to try again.',
    };
  }
  if (status >= 500) {
    return {
      retryable: true,
      errorKind: 'transient',
      errorMessage: 'The upload service is temporarily unavailable. Your photo was not lost.',
      recoveryHint: 'Wait a moment and select Retry to try again.',
    };
  }
  return {
    retryable: true,
    errorKind: 'transient',
    errorMessage: 'The upload service returned an unexpected response. Your photo was not lost.',
    recoveryHint: 'Wait a moment and select Retry to try again.',
  };
}

async function parseUploadResponse(response: Response): Promise<ParsedUploadResponse> {
  const status = typeof response.status === 'number' ? response.status : response.ok ? 200 : 500;
  const contentType =
    typeof response.headers?.get === 'function'
      ? (response.headers.get('content-type') ?? '').toLowerCase()
      : '';

  if (contentType && !contentType.includes('json')) {
    return {
      ok: false,
      ...mapHttpStatusFallbackError(status),
    };
  }

  if (typeof response.json !== 'function') {
    return {
      ok: false,
      ...mapHttpStatusFallbackError(status),
    };
  }

  try {
    const parsed: unknown = await response.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        ...mapHttpStatusFallbackError(status),
      };
    }
    return {
      ok: true,
      payload: parsed as UploadResponsePayload,
    };
  } catch {
    return {
      ok: false,
      ...mapHttpStatusFallbackError(status),
    };
  }
}

export function GuestPhotoDropzone({
  onUploadSuccess,
  onQueueSummaryChange,
  defaultUploaderName,
  dropzoneRef,
  className,
  approvedPhotoIds,
}: GuestPhotoDropzoneProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [uploads, setUploads] = useState<UploadStatus[]>([]);
  const [uploaderName, setUploaderName] = useState(() => defaultUploaderName?.trim() ?? '');
  const hasEditedUploaderNameRef = useRef(false);
  const hasHydratedReceiptsRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeBatchesRef = useRef<Map<string, ActiveBatchState>>(new Map());
  const inFlightItemIdsRef = useRef<Set<string>>(new Set());
  const previewUrlsRef = useRef<Map<string, string>>(new Map());
  const uploadsRef = useRef<UploadStatus[]>(uploads);
  const isMountedRef = useRef(true);
  const uploadCounterRef = useRef(0);
  const batchCounterRef = useRef(0);
  const processQueueRef = useRef<() => void>(() => {});

  useEffect(() => {
    const trimmedDefault = defaultUploaderName?.trim() ?? '';
    if (trimmedDefault && !hasEditedUploaderNameRef.current) {
      setUploaderName(trimmedDefault);
    }
  }, [defaultUploaderName]);

  useEffect(() => {
    if (hasHydratedReceiptsRef.current) return;
    hasHydratedReceiptsRef.current = true;
    const stored = readPendingReceiptsFromStorage();
    if (stored.length === 0) return;

    const remaining = stored.filter((r) => !isReceiptModeratedApproved(r, approvedPhotoIds));
    if (remaining.length !== stored.length) {
      writePendingReceiptsToStorage(remaining);
    }
    if (remaining.length === 0) return;

    const restoredItems: UploadStatus[] = remaining.map((r, idx) => ({
      id: r.id,
      nodeId: r.nodeId,
      mediaId: r.mediaId,
      filename: r.filename,
      size: r.size,
      progress: 100,
      status: 'success',
      caption: r.caption,
      uploaderName: r.uploaderName,
      formatLabel: r.formatLabel || resolveFormatLabel(r.filename),
      isHeic: r.isHeic,
      publishedLive: false,
      isRestoredReceipt: true,
      order: idx,
    }));

    setUploads((prev) => {
      const existingIds = new Set(prev.map((u) => u.id));
      const merged = [
        ...restoredItems.filter((item) => !existingIds.has(item.id)),
        ...prev,
      ];
      uploadsRef.current = merged;
      return merged;
    });
  }, [approvedPhotoIds]);

  useEffect(() => {
    if (getApprovedPhotoIdCount(approvedPhotoIds) === 0) return;
    const stored = readPendingReceiptsFromStorage();
    if (stored.length > 0) {
      const remaining = stored.filter((r) => !isReceiptModeratedApproved(r, approvedPhotoIds));
      if (remaining.length !== stored.length) {
        writePendingReceiptsToStorage(remaining);
      }
    }

    setUploads((prev) => {
      let changed = false;
      const next: UploadStatus[] = [];
      for (const item of prev) {
        if (
          item.status === 'success' &&
          !item.publishedLive &&
          isReceiptModeratedApproved(item, approvedPhotoIds)
        ) {
          changed = true;
          if (item.isRestoredReceipt) {
            continue;
          }
          next.push({ ...item, publishedLive: true });
          continue;
        }
        next.push(item);
      }
      if (!changed) return prev;
      uploadsRef.current = next;
      return next;
    });
  }, [approvedPhotoIds]);

  const revokePreviewForId = useCallback((id: string) => {
    const existingUrl = previewUrlsRef.current.get(id);
    if (existingUrl) {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(existingUrl);
        } catch {
          // Ignore environments without revokeObjectURL implementation
        }
      }
      previewUrlsRef.current.delete(id);
    }
  }, []);

  const revokeAllPreviews = useCallback(() => {
    previewUrlsRef.current.forEach((previewUrl) => {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(previewUrl);
        } catch {
          // Ignore environments without revokeObjectURL implementation
        }
      }
    });
    previewUrlsRef.current.clear();
  }, []);

  const validateFile = useCallback(
    (file: File): { errorMessage: string; recoveryHint: string } | null => {
      if (file.size > MAX_GUEST_PHOTO_SIZE) {
        return {
          errorMessage: `"${file.name}" exceeds the 10 MB limit (${(file.size / (1024 * 1024)).toFixed(1)} MB).`,
          recoveryHint:
            'Export or resize the photo under 10 MB, or choose another JPEG, PNG, WebP, or HEIC image.',
        };
      }
      const ext = getFileExtension(file.name);
      const mime = (file.type || '').toLowerCase();
      const isAllowedHeicFallback =
        isHeicExtension(ext) && (mime === '' || mime === 'application/octet-stream');
      if (
        (!GUEST_PHOTO_ACCEPTED_TYPES.includes(mime) && !isAllowedHeicFallback) ||
        !GUEST_PHOTO_ALLOWED_EXTENSIONS.includes(ext)
      ) {
        return {
          errorMessage: `"${file.name}" is an unsupported format. Please upload JPEG, PNG, WebP, or HEIC images.`,
          recoveryHint: 'Convert or choose a JPEG, PNG, WebP, or HEIC photo under 10 MB.',
        };
      }
      return null;
    },
    []
  );

  const persistNewPendingReceipts = useCallback(
    (newReceipts: PendingUploadReceipt[]) => {
      if (newReceipts.length === 0) return;
      const existing = readPendingReceiptsFromStorage().filter(
        (entry) => !isReceiptModeratedApproved(entry, approvedPhotoIds)
      );
      const seenKeys = new Set<string>();
      const combined: PendingUploadReceipt[] = [];
      for (const receipt of [...newReceipts, ...existing]) {
        const dedupeKey = receipt.nodeId || receipt.mediaId || receipt.id;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);
        combined.push(receipt);
      }
      writePendingReceiptsToStorage(combined);
    },
    [approvedPhotoIds]
  );

  const uploadBatch = useCallback(
    async (batchItems: UploadStatus[]) => {
      if (batchItems.length === 0) return;

      const batchId = `batch-${++batchCounterRef.current}`;
      const controller = new AbortController();
      const batchItemIds = new Set(batchItems.map((item) => item.id));
      activeBatchesRef.current.set(batchId, {
        controller,
        itemIds: new Set(batchItemIds),
      });
      batchItemIds.forEach((id) => inFlightItemIdsRef.current.add(id));

      setUploads((prev) => {
        const next = prev.map((item) =>
          batchItemIds.has(item.id)
            ? { ...item, status: 'uploading' as const, progress: 30 }
            : item
        );
        uploadsRef.current = next;
        return next;
      });

      try {
        const formData = new FormData();
        const trimmedUploaderName = batchItems[0]?.uploaderName?.trim();
        if (trimmedUploaderName) {
          formData.append('uploaderName', trimmedUploaderName);
        }

        batchItems.forEach((item) => {
          if (item.file) {
            formData.append('files', item.file);
            formData.append('captions', item.caption?.trim() ?? '');
            formData.append(
              'idempotencyKeys',
              item.idempotencyKey || generateClientIdempotencyKey()
            );
          }
        });

        if (batchItems.length === 1) {
          const singleCaption = batchItems[0]?.caption?.trim();
          if (singleCaption) {
            formData.append('caption', singleCaption);
          }
        }

        setUploads((prev) => {
          const next = prev.map((item) =>
            batchItemIds.has(item.id) ? { ...item, progress: 60 } : item
          );
          uploadsRef.current = next;
          return next;
        });

        const response = await fetch(withBasePath('/api/guest/photos/upload'), {
          method: 'POST',
          body: formData,
          signal: controller.signal,
        });

        const parsedResponse = await parseUploadResponse(response);

        const activeBatch = activeBatchesRef.current.get(batchId);
        const remainingIds = activeBatch ? new Set(activeBatch.itemIds) : batchItemIds;

        if (!parsedResponse.ok) {
          if (isMountedRef.current) {
            setUploads((prev) => {
              const next = prev.map((item) => {
                if (!remainingIds.has(item.id)) return item;
                return {
                  ...item,
                  status: 'error' as const,
                  retryable: parsedResponse.retryable,
                  errorKind: parsedResponse.errorKind,
                  progress: 0,
                  errorMessage: parsedResponse.errorMessage,
                  recoveryHint: parsedResponse.recoveryHint,
                };
              });
              uploadsRef.current = next;
              return next;
            });
          }
          return;
        }

        const json = parsedResponse.payload;
        const structuredResults: BatchUploadItemResult[] | null = Array.isArray(json?.results)
          ? (json.results as BatchUploadItemResult[])
          : null;

        if ((!response.ok || !json.success) && !structuredResults) {
          const responseStatus = typeof response.status === 'number' ? response.status : 500;
          const isPermanentTopLevel =
            responseStatus === 413 ||
            Boolean(json.code && PERMANENT_SERVER_ERROR_CODES.has(json.code));
          const fallbackForStatus = mapHttpStatusFallbackError(responseStatus);
          const rawErrorMsg =
            responseStatus === 413
              ? fallbackForStatus.errorMessage
              : responseStatus === 429 || responseStatus >= 500
                ? json.error || fallbackForStatus.errorMessage
                : json.error || 'Failed to upload photo';
          const recoveryHint = isPermanentTopLevel
            ? 'Export or resize the photo under 10 MB, or choose another JPEG, PNG, WebP, or HEIC image.'
            : responseStatus === 429 || responseStatus >= 500
              ? fallbackForStatus.recoveryHint
              : 'Retry this photo or choose another JPEG, PNG, WebP, or HEIC image under 10 MB.';
          if (isMountedRef.current) {
            setUploads((prev) => {
              const next = prev.map((item) => {
                if (!remainingIds.has(item.id)) return item;
                const identifiedError = rawErrorMsg.includes(item.filename)
                  ? rawErrorMsg
                  : `${item.filename}: ${rawErrorMsg}`;
                return {
                  ...item,
                  status: 'error' as const,
                  retryable: !isPermanentTopLevel,
                  errorKind: isPermanentTopLevel
                    ? ('server_validation' as const)
                    : ('transient' as const),
                  progress: 0,
                  errorMessage: identifiedError,
                  recoveryHint,
                };
              });
              uploadsRef.current = next;
              return next;
            });
          }
          return;
        }

        const dataItems: UploadedPhoto[] = Array.isArray(json.data)
          ? json.data
          : json.data
            ? [json.data]
            : [];

        const outcomeByItemId = new Map<
          string,
          | { ok: true; photo?: UploadedPhoto }
          | {
            ok: false;
            retryable: boolean;
            errorKind: 'server_validation' | 'transient';
            errorMessage: string;
            recoveryHint?: string;
          }
        >();

        if (structuredResults && structuredResults.length > 0) {
          batchItems.forEach((item, index) => {
            const matched =
              structuredResults.find((entry) => entry.index === index) ??
              structuredResults[index];
            if (!matched) {
              const fallbackErr = json.error || 'Failed to upload photo';
              outcomeByItemId.set(item.id, {
                ok: false,
                retryable: true,
                errorKind: 'transient',
                errorMessage: fallbackErr.includes(item.filename)
                  ? fallbackErr
                  : `${item.filename}: ${fallbackErr}`,
                recoveryHint:
                  'Choose another JPEG, PNG, WebP, or HEIC photo under 10 MB.',
              });
              return;
            }
            const isSucceeded =
              matched.ok === true ||
              matched.status === 'uploaded' ||
              matched.status === 'APPROVED' ||
              matched.status === 'PENDING';
            if (isSucceeded) {
              outcomeByItemId.set(item.id, {
                ok: true,
                photo: matched.data ?? matched.photo ?? dataItems[index],
              });
            } else {
              const isPermanentServerValidation = Boolean(
                matched.code && PERMANENT_SERVER_ERROR_CODES.has(matched.code)
              );
              const rawItemErr = matched.error || json.error || 'Failed to upload photo';
              outcomeByItemId.set(item.id, {
                ok: false,
                retryable: !isPermanentServerValidation,
                errorKind: isPermanentServerValidation ? 'server_validation' : 'transient',
                errorMessage: rawItemErr.includes(item.filename)
                  ? rawItemErr
                  : `${item.filename}: ${rawItemErr}`,
                recoveryHint:
                  matched.recoveryHint ||
                  'Choose another JPEG, PNG, WebP, or HEIC photo under 10 MB.',
              });
            }
          });
        } else {
          batchItems.forEach((item, index) => {
            outcomeByItemId.set(item.id, {
              ok: true,
              photo: dataItems[index] ?? dataItems[0],
            });
          });
        }

        const pendingReceiptsToSave: PendingUploadReceipt[] = [];
        const approvedPhotosToNotify: UploadedPhoto[] = [];

        const isApprovedUpload = (
          photo: UploadedPhoto | null | undefined
        ): boolean =>
          Boolean(
            photo && photo.status === 'APPROVED' && photo.isVisible !== false && photo.url
          );

        batchItems.forEach((item) => {
          if (!remainingIds.has(item.id)) return;
          const outcome = outcomeByItemId.get(item.id);
          if (!outcome || !outcome.ok) return;
          const photo = outcome.photo;
          if (photo && isApprovedUpload(photo)) {
            approvedPhotosToNotify.push({
              id: photo.nodeId || photo.id,
              url: photo.url,
              title: photo.title,
              altText: photo.altText,
              uploaderName: photo.uploaderName,
              caption: photo.caption,
              createdAt: photo.createdAt,
              nodeId: photo.nodeId,
              status: photo.status,
              isVisible: photo.isVisible,
            });
          } else {
            pendingReceiptsToSave.push({
              id: item.id,
              nodeId: photo?.nodeId,
              mediaId: photo?.id,
              filename: item.filename,
              size: item.size,
              caption: photo?.caption ?? item.caption,
              uploaderName: photo?.uploaderName ?? item.uploaderName,
              formatLabel: item.formatLabel,
              isHeic: item.isHeic,
              createdAt:
                typeof photo?.createdAt === 'string'
                  ? photo.createdAt
                  : new Date().toISOString(),
            });
          }
        });

        if (pendingReceiptsToSave.length > 0) {
          persistNewPendingReceipts(pendingReceiptsToSave);
        }

        if (isMountedRef.current) {
          setUploads((prev) => {
            const next = prev.map((item) => {
              if (!remainingIds.has(item.id)) return item;
              const outcome = outcomeByItemId.get(item.id);
              if (!outcome) return item;
              if (!outcome.ok) {
                return {
                  ...item,
                  status: 'error' as const,
                  retryable: outcome.retryable,
                  errorKind: outcome.errorKind,
                  progress: 0,
                  errorMessage: outcome.errorMessage,
                  recoveryHint: outcome.recoveryHint,
                };
              }
              const matchedPhoto = outcome.photo;
              const publishedLive = Boolean(
                matchedPhoto &&
                  matchedPhoto.status === 'APPROVED' &&
                  matchedPhoto.isVisible !== false
              );
              return {
                ...item,
                nodeId: matchedPhoto?.nodeId ?? item.nodeId,
                mediaId: matchedPhoto?.id ?? item.mediaId,
                status: 'success' as const,
                retryable: undefined,
                errorKind: undefined,
                progress: 100,
                errorMessage: undefined,
                recoveryHint: undefined,
                url: matchedPhoto?.url,
                publishedLive,
                isRestoredReceipt: false,
              };
            });
            uploadsRef.current = next;
            return next;
          });
        }

        if (onUploadSuccess && approvedPhotosToNotify.length > 0) {
          approvedPhotosToNotify.forEach((approvedPhoto) => {
            onUploadSuccess(approvedPhoto);
          });
        }
      } catch (err: unknown) {
        const isAbort =
          (err instanceof Error && err.name === 'AbortError') ||
          (typeof err === 'object' &&
            err !== null &&
            (err as { name?: string }).name === 'AbortError');

        const activeBatch = activeBatchesRef.current.get(batchId);
        const remainingIds = activeBatch ? new Set(activeBatch.itemIds) : new Set<string>();

        if (isAbort) {
          if (isMountedRef.current && remainingIds.size > 0) {
            setUploads((prev) => {
              const next = prev.filter((item) => {
                if (remainingIds.has(item.id)) {
                  revokePreviewForId(item.id);
                  return false;
                }
                return true;
              });
              uploadsRef.current = next;
              return next;
            });
          }
          return;
        }

        if (!isMountedRef.current) return;
        setUploads((prev) => {
          const next = prev.map((item) => {
            if (!remainingIds.has(item.id)) return item;
            return {
              ...item,
              status: 'error' as const,
              retryable: true,
              errorKind: 'transient' as const,
              progress: 0,
              errorMessage: 'Could not reach the upload service. Your photo was not lost.',
              recoveryHint:
                'Check your Wi-Fi connection and select Retry to try uploading again.',
            };
          });
          uploadsRef.current = next;
          return next;
        });
      } finally {
        activeBatchesRef.current.delete(batchId);
        batchItemIds.forEach((id) => inFlightItemIdsRef.current.delete(id));
        processQueueRef.current();
      }
    },
    [onUploadSuccess, persistNewPendingReceipts, revokePreviewForId]
  );

  const processQueue = useCallback(() => {
    const activeCount = activeBatchesRef.current.size;
    if (activeCount >= MAX_CONCURRENT_UPLOADS) {
      return;
    }

    const availableSlots = MAX_CONCURRENT_UPLOADS - activeCount;
    const currentUploads = uploadsRef.current;

    const pendingItems = currentUploads
      .filter(
        (item) =>
          item.status === 'pending' &&
          Boolean(item.file) &&
          !inFlightItemIdsRef.current.has(item.id)
      )
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    if (pendingItems.length === 0) {
      return;
    }

    let cursor = 0;
    for (let slot = 0; slot < availableSlots && cursor < pendingItems.length; slot += 1) {
      const chunk = pendingItems.slice(cursor, cursor + MAX_FILES_PER_BATCH);
      cursor += chunk.length;
      if (chunk.length > 0) {
        void uploadBatch(chunk);
      }
    }
  }, [uploadBatch]);

  useEffect(() => {
    uploadsRef.current = uploads;
    processQueueRef.current = processQueue;
    processQueue();
  }, [uploads, processQueue]);

  useEffect(() => {
    isMountedRef.current = true;
    const batches = activeBatchesRef.current;
    const inFlightIds = inFlightItemIdsRef.current;
    return () => {
      isMountedRef.current = false;
      batches.forEach((batch) => {
        batch.controller.abort();
      });
      batches.clear();
      inFlightIds.clear();
      revokeAllPreviews();
    };
  }, [revokeAllPreviews]);

  const handleFiles = useCallback(
    (files: FileList | File[]) => {
      const fileArray = Array.from(files);
      if (fileArray.length === 0) return;

      const newStatuses: UploadStatus[] = [];

      fileArray.forEach((file) => {
        const id = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
        const idempotencyKey = generateClientIdempotencyKey();
        const validationFailure = validateFile(file);
        const ext = getFileExtension(file.name);
        const heic = isHeicExtension(ext);
        const formatLabel = resolveFormatLabel(file.name);

        let previewUrl: string | undefined;
        if (
          !validationFailure &&
          !heic &&
          typeof URL !== 'undefined' &&
          typeof URL.createObjectURL === 'function'
        ) {
          try {
            previewUrl = URL.createObjectURL(file);
            previewUrlsRef.current.set(id, previewUrl);
          } catch {
            previewUrl = undefined;
          }
        }

        if (validationFailure) {
          newStatuses.push({
            id,
            idempotencyKey,
            filename: file.name,
            size: file.size,
            progress: 0,
            status: 'error',
            retryable: false,
            errorKind: 'validation',
            errorMessage: validationFailure.errorMessage,
            recoveryHint: validationFailure.recoveryHint,
            isHeic: heic,
            formatLabel,
            order: uploadCounterRef.current++,
          });
        } else {
          newStatuses.push({
            id,
            idempotencyKey,
            filename: file.name,
            size: file.size,
            progress: 0,
            status: 'staged',
            previewUrl,
            isHeic: heic,
            formatLabel,
            caption: '',
            file,
            order: uploadCounterRef.current++,
          });
        }
      });

      setUploads((prev) => {
        const next = [...prev, ...newStatuses];
        uploadsRef.current = next;
        return next;
      });
    },
    [validateFile]
  );

  const handleItemCaptionChange = useCallback((uploadId: string, nextCaption: string) => {
    setUploads((prev) => {
      const next = prev.map((item) =>
        item.id === uploadId ? { ...item, caption: nextCaption } : item
      );
      uploadsRef.current = next;
      return next;
    });
  }, []);

  const handlePreviewError = useCallback(
    (uploadId: string) => {
      revokePreviewForId(uploadId);
      setUploads((prev) => {
        const next = prev.map((item) =>
          item.id === uploadId
            ? { ...item, previewUrl: undefined, previewFailed: true }
            : item
        );
        uploadsRef.current = next;
        return next;
      });
    },
    [revokePreviewForId]
  );

  const handleConfirmStagedUploads = useCallback(() => {
    const confirmedUploaderName = uploaderName.trim() || undefined;

    setUploads((prev) => {
      const next = prev.map((item) =>
        item.status === 'staged'
          ? {
            ...item,
            idempotencyKey: item.idempotencyKey || generateClientIdempotencyKey(),
            status: 'pending' as const,
            uploaderName: confirmedUploaderName,
            caption: item.caption?.trim() || undefined,
          }
          : item
      );
      uploadsRef.current = next;
      return next;
    });

    processQueueRef.current();
  }, [uploaderName]);

  const handleRetry = useCallback(
    (uploadId: string) => {
      const item = uploadsRef.current.find((u) => u.id === uploadId);
      if (!item || !isItemRetryable(item) || !item.file) return;

      const validationFailure = validateFile(item.file);
      if (validationFailure) {
        setUploads((prev) => {
          const next = prev.map((u) =>
            u.id === uploadId
              ? {
                ...u,
                status: 'error' as const,
                retryable: false,
                errorKind: 'validation' as const,
                file: undefined,
                progress: 0,
                errorMessage: validationFailure.errorMessage,
                recoveryHint: validationFailure.recoveryHint,
              }
              : u
          );
          uploadsRef.current = next;
          return next;
        });
        return;
      }

      const updatedUploaderName = uploaderName.trim() || item.uploaderName;
      const updatedCaption = item.caption?.trim() || undefined;

      setUploads((prev) => {
        const next = prev.map((u) =>
          u.id === uploadId
            ? {
              ...u,
              idempotencyKey: u.idempotencyKey || generateClientIdempotencyKey(),
              status: 'pending' as const,
              retryable: undefined,
              errorKind: undefined,
              progress: 0,
              errorMessage: undefined,
              recoveryHint: undefined,
              order: uploadCounterRef.current++,
              uploaderName: updatedUploaderName,
              caption: updatedCaption,
            }
            : u
        );
        uploadsRef.current = next;
        return next;
      });

      processQueueRef.current();
    },
    [validateFile, uploaderName]
  );

  const handleRetryAllFailed = useCallback(() => {
    const currentUploader = uploaderName.trim() || undefined;
    let queuedAny = false;

    setUploads((prev) => {
      const next = prev.map((item) => {
        if (item.status !== 'error' || !isItemRetryable(item) || !item.file) {
          return item;
        }
        const validationFailure = validateFile(item.file);
        if (validationFailure) {
          return {
            ...item,
            status: 'error' as const,
            retryable: false,
            errorKind: 'validation' as const,
            file: undefined,
            progress: 0,
            errorMessage: validationFailure.errorMessage,
            recoveryHint: validationFailure.recoveryHint,
          };
        }
        queuedAny = true;
        return {
          ...item,
          idempotencyKey: item.idempotencyKey || generateClientIdempotencyKey(),
          status: 'pending' as const,
          retryable: undefined,
          errorKind: undefined,
          progress: 0,
          errorMessage: undefined,
          recoveryHint: undefined,
          order: uploadCounterRef.current++,
          uploaderName: currentUploader || item.uploaderName,
          caption: item.caption?.trim() || undefined,
        };
      });
      uploadsRef.current = next;
      return next;
    });

    if (queuedAny) {
      processQueueRef.current();
    }
  }, [uploaderName, validateFile]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleFiles(e.dataTransfer.files);
      }
    },
    [handleFiles]
  );

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFiles(e.target.files);
      e.target.value = '';
    }
  };

  const openFilePicker = () => {
    fileInputRef.current?.click();
  };

  const removeUploadItem = (id: string) => {
    const targetItem = uploadsRef.current.find((item) => item.id === id);
    if (targetItem) {
      const existingReceipts = readPendingReceiptsFromStorage();
      if (existingReceipts.length > 0) {
        const filtered = existingReceipts.filter(
          (receipt) =>
            receipt.id !== id &&
            (!targetItem.nodeId || receipt.nodeId !== targetItem.nodeId) &&
            (!targetItem.mediaId || receipt.mediaId !== targetItem.mediaId)
        );
        if (filtered.length !== existingReceipts.length) {
          writePendingReceiptsToStorage(filtered);
        }
      }
    }

    revokePreviewForId(id);

    activeBatchesRef.current.forEach((batch, batchId) => {
      if (batch.itemIds.has(id)) {
        batch.itemIds.delete(id);
        if (batch.itemIds.size === 0) {
          batch.controller.abort();
          activeBatchesRef.current.delete(batchId);
        }
      }
    });
    inFlightItemIdsRef.current.delete(id);

    setUploads((prev) => {
      const next = prev.filter((item) => item.id !== id);
      uploadsRef.current = next;
      return next;
    });
    processQueueRef.current();
  };

  const handleClearStatus = () => {
    activeBatchesRef.current.forEach((batch) => {
      batch.controller.abort();
    });
    activeBatchesRef.current.clear();
    inFlightItemIdsRef.current.clear();
    revokeAllPreviews();
    writePendingReceiptsToStorage([]);
    setUploads(() => {
      uploadsRef.current = [];
      return [];
    });
  };

  const sessionUploads = uploads.filter((item) => !item.isRestoredReceipt);
  const stagedItems = uploads.filter((item) => item.status === 'staged');
  const stagedCount = stagedItems.length;
  const stagedBatchCount = Math.ceil(stagedCount / MAX_FILES_PER_BATCH);
  const stagedCaptionCount = stagedItems.filter((item) => Boolean(item.caption?.trim())).length;
  const pendingCount = uploads.filter((item) => item.status === 'pending').length;
  const uploadingItems = uploads.filter((item) => item.status === 'uploading');
  const uploadingCount = uploadingItems.length;
  const activeCount = pendingCount + uploadingCount;
  const completedCount = uploads.filter((item) => item.status === 'success').length;
  const sessionCompletedCount = sessionUploads.filter((item) => item.status === 'success').length;
  const publishedLiveCount = sessionUploads.filter(
    (item) => item.status === 'success' && Boolean(item.publishedLive)
  ).length;
  const errorItems = uploads.filter((item) => item.status === 'error');
  const errorCount = errorItems.length;
  const retryableFailedCount = errorItems.filter(isItemRetryable).length;
  const pendingReviewCount = uploads.filter(
    (item) => item.status === 'success' && !item.publishedLive
  ).length;
  const sessionTotalCount = sessionUploads.length;
  const activeBatchItems = sessionUploads.filter((item) => item.status !== 'staged');
  const progressPercent =
    activeBatchItems.length > 0
      ? Math.round(
        activeBatchItems.reduce((sum, item) => {
          if (item.status === 'success') return sum + 100;
          if (item.status === 'uploading') return sum + item.progress;
          return sum;
        }, 0) / activeBatchItems.length
      )
      : 0;
  const trimmedUploaderName = uploaderName.trim();

  useEffect(() => {
    onQueueSummaryChange?.({
      totalCount: uploads.length,
      sessionTotalCount,
      stagedCount,
      stagedBatchCount,
      stagedCaptionCount,
      pendingCount,
      uploadingCount,
      activeCount,
      completedCount,
      sessionCompletedCount,
      publishedLiveCount,
      pendingReviewCount,
      errorCount,
      retryableFailedCount,
      progressPercent,
      uploaderName: trimmedUploaderName,
    });
  }, [
    onQueueSummaryChange,
    uploads.length,
    sessionTotalCount,
    stagedCount,
    stagedBatchCount,
    stagedCaptionCount,
    pendingCount,
    uploadingCount,
    activeCount,
    completedCount,
    sessionCompletedCount,
    publishedLiveCount,
    pendingReviewCount,
    errorCount,
    retryableFailedCount,
    progressPercent,
    trimmedUploaderName,
  ]);

  const batchSummaryText =
    completedCount > 0 && errorCount > 0
      ? `${completedCount} uploaded, ${errorCount} failed`
      : completedCount > 0
        ? `${completedCount} uploaded`
        : errorCount > 0
          ? `${errorCount} failed`
          : '';

  const liveStatusAnnouncement = (() => {
    if (activeCount > 0) {
      const batchTotal = activeCount + sessionCompletedCount + errorCount;
      const inProgressIndex = Math.min(sessionCompletedCount + uploadingCount, batchTotal);
      const parts = [
        `Uploading ${inProgressIndex} of ${batchTotal} ${batchTotal === 1 ? 'photo' : 'photos'}`,
      ];
      if (sessionCompletedCount > 0) {
        parts.push(`${sessionCompletedCount} uploaded`);
      }
      if (errorCount > 0) {
        parts.push(`${errorCount} failed`);
      }
      return `${parts.join(', ')}.`;
    }
    if (stagedCount > 0) {
      const photoWord = stagedCount === 1 ? 'photo' : 'photos';
      const batchWord = stagedBatchCount === 1 ? 'batch' : 'batches';
      return `${stagedCount} ${photoWord} staged in ${stagedBatchCount} ${batchWord}. Ready to upload.`;
    }
    if (sessionCompletedCount > 0 && errorCount > 0) {
      return `${sessionCompletedCount} uploaded, ${errorCount} failed.`;
    }
    if (sessionCompletedCount > 0) {
      return `${sessionCompletedCount} ${sessionCompletedCount === 1 ? 'photo' : 'photos'} uploaded.`;
    }
    if (errorCount > 0) {
      return `${errorCount} ${errorCount === 1 ? 'upload' : 'uploads'} failed.`;
    }
    return '';
  })();

  return (
    <div className={className}>
      <LiveStatusRegion data-testid="dropzone-live-status">
        {liveStatusAnnouncement}
      </LiveStatusRegion>
      <div className="mb-4">
        <FormGroup>
          <Label
            htmlFor="guest-photo-uploader-name"
            className="font-medium text-stone-800 dark:text-stone-200 mb-1"
          >
            Your Name{' '}
            <span className="text-[var(--color-muted-text,#4b5563)] dark:text-stone-300 font-normal">
              (optional)
            </span>
          </Label>
          <Input
            id="guest-photo-uploader-name"
            name="uploaderName"
            type="text"
            autoComplete="name"
            maxLength={100}
            value={uploaderName}
            onChange={(e) => {
              hasEditedUploaderNameRef.current = true;
              setUploaderName(e.target.value);
            }}
            placeholder="e.g. Aunt Clara"
            data-testid="guest-photo-uploader-name"
            style={{ borderRadius: '0.75rem' }}
            className="rounded-xl bg-white dark:bg-stone-900 px-3.5 py-2 text-stone-900 dark:text-stone-100 placeholder:text-[var(--color-muted-text,#4b5563)]"
          />
        </FormGroup>
      </div>

      <label htmlFor="guest-photo-file-input" className="sr-only">
        Upload wedding photos
      </label>
      <input
        type="file"
        id="guest-photo-file-input"
        ref={fileInputRef}
        onChange={handleFileInputChange}
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
        multiple
        className="hidden"
        data-testid="guest-photo-file-input"
        aria-label="Upload wedding photos"
      />

      <div
        ref={dropzoneRef}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={openFilePicker}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openFilePicker();
          }
        }}
        data-testid="guest-photo-dropzone"
        className={`relative border-2 border-dashed rounded-2xl p-6 sm:p-8 text-center cursor-pointer transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring,var(--color-primary,#B91C1C))] focus-visible:ring-offset-2 focus-visible:forced-colors:outline focus-visible:forced-colors:outline-2 ${
          isDragging
            ? 'border-[var(--color-primary,#B91C1C)] bg-primary/10 scale-[1.01]'
            : 'border-[var(--color-surface-border,#6b7280)] bg-stone-50/60 dark:bg-stone-900/40 hover:border-[var(--color-primary,#B91C1C)] hover:bg-stone-100/80 dark:hover:bg-stone-900/80'
        }`}
      >
        <div className="flex flex-col items-center justify-center space-y-3">
          <div className="p-3.5 rounded-full bg-primary/10 text-primary">
            <Icon name="Upload" className="w-7 h-7" />
          </div>
          <div>
            <p className="text-lg font-semibold text-stone-800 dark:text-stone-100">
              {isDragging
                ? 'Drop your photos here!'
                : stagedCount > 0
                  ? 'Tap to add more photos'
                  : 'Share Your Wedding Photos'}
            </p>
            <p className="text-sm text-stone-700 dark:text-stone-200 mt-1">
              Drag and drop image files here, or{' '}
              <span className="text-primary font-semibold underline">browse files</span>
            </p>
          </div>
          <p className="text-xs text-[var(--color-muted-text,#4b5563)] dark:text-stone-300">
            Supports JPEG, PNG, WebP, and HEIC (up to 10 MB per file)
          </p>
        </div>
      </div>

      {uploads.length > 0 && (
        <div className="mt-6 space-y-3" data-testid="upload-progress-container">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-semibold text-stone-800 dark:text-stone-200">
                Upload Status
              </h2>
              {stagedCount > 0 && (
                <span
                  data-testid="staged-batch-pill"
                  className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-[var(--color-primary-text,var(--color-primary,#B91C1C))]"
                >
                  {`${stagedCount} · ${stagedBatchCount} ${stagedBatchCount === 1 ? 'Batch' : 'Batches'}`}
                </span>
              )}
              {batchSummaryText && (
                <span
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  data-testid="upload-batch-summary"
                  className="inline-flex items-center rounded-full bg-stone-100 dark:bg-stone-800 px-2.5 py-0.5 text-xs font-semibold text-stone-700 dark:text-stone-200"
                >
                  {batchSummaryText}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {retryableFailedCount > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleRetryAllFailed}
                  data-testid="retry-failed-button"
                  className="gap-1.5 border-[var(--color-primary,#B91C1C)] text-[var(--color-primary-text,var(--color-primary,#B91C1C))] hover:bg-primary/10"
                >
                  <Icon name="RotateCw" className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{`Retry Failed (${retryableFailedCount})`}</span>
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleClearStatus}
                className="text-[var(--color-muted-text,#4b5563)] dark:text-stone-300 hover:text-stone-900 dark:hover:text-stone-100"
                data-testid="clear-status-button"
              >
                Clear status
              </Button>
            </div>
          </div>

          <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1" data-testid="staged-photo-list">
            {uploads.map((item) => {
              const itemRetryable = isItemRetryable(item);
              const showCaptionInput =
                item.status === 'staged' || (item.status === 'error' && itemRetryable);
              const showHeicBadge = Boolean(item.isHeic) || (!item.previewUrl && Boolean(item.previewFailed));
              const errorElementId = `upload-error-${item.id}`;
              const hasItemError = item.status === 'error' && Boolean(item.errorMessage);

              return (
                <div
                  key={item.id}
                  data-testid={`upload-status-item-${item.id}`}
                  className={`p-3 rounded-xl border shadow-sm flex flex-col gap-2 ${
                    item.status === 'error'
                      ? 'border-red-200 dark:border-red-900/60 bg-red-50/40 dark:bg-red-950/20'
                      : 'border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <div className="w-14 h-14 rounded-lg overflow-hidden shrink-0 bg-stone-100 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 flex items-center justify-center">
                      {item.previewUrl && !item.isHeic ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={item.previewUrl}
                          alt={`Preview of ${item.filename}`}
                          data-testid="upload-thumbnail-preview"
                          onError={() => handlePreviewError(item.id)}
                          className="w-full h-full object-cover"
                        />
                      ) : showHeicBadge ? (
                        <div
                          data-testid="upload-heic-badge"
                          className="flex flex-col items-center justify-center text-[var(--color-muted-text,#4b5563)] dark:text-stone-200 px-1"
                        >
                          <Icon name="Image" className="w-4 h-4 mb-0.5 shrink-0" aria-hidden="true" />
                          <span className="text-[10px] font-bold tracking-wider uppercase">
                            HEIC
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center justify-center text-[var(--color-muted-text,#4b5563)] dark:text-stone-200 px-1">
                          <Icon name="Image" className="w-4 h-4 mb-0.5 shrink-0" aria-hidden="true" />
                          <span className="text-[10px] font-bold tracking-wider uppercase">
                            {item.formatLabel || 'IMG'}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-semibold text-sm text-stone-800 dark:text-stone-100 truncate">
                            {item.filename}
                          </span>
                          <span className="text-xs text-[var(--color-muted-text,#4b5563)] dark:text-stone-300 shrink-0">
                            ({(item.size / (1024 * 1024)).toFixed(1)} MB)
                          </span>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {item.status === 'staged' && (
                            <span
                              className="text-xs text-[var(--color-primary-text,var(--color-primary,#B91C1C))] flex items-center gap-1 font-medium"
                              data-testid="upload-staged-badge"
                            >
                              Ready to upload
                            </span>
                          )}
                          {item.status === 'pending' && (
                            <span
                              role="status"
                              aria-live="polite"
                              className="text-xs text-[var(--color-muted-text,#4b5563)] dark:text-stone-300 flex items-center gap-1 font-medium"
                              data-testid="upload-pending-badge"
                            >
                              <span className="sr-only">{`${item.filename}: `}</span>
                              <span>Queued</span>
                            </span>
                          )}
                          {item.status === 'uploading' && (
                            <span className="text-xs text-primary flex items-center gap-1 font-medium">
                              <Icon name="Loader2" className="w-3.5 h-3.5 animate-spin" />
                              <span>Uploading...</span>
                            </span>
                          )}
                          {item.status === 'success' &&
                            (item.publishedLive ? (
                              <span
                                className="text-xs text-[var(--color-status-success-text,#166534)] flex items-center gap-1 font-medium"
                                data-testid="upload-success-badge"
                              >
                                <Icon
                                  name="Check"
                                  className="w-3.5 h-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>Published Live</span>
                              </span>
                            ) : (
                              <span
                                className="text-xs text-[var(--color-warning-text,#78350f)] flex items-center gap-1 font-medium"
                                data-testid="upload-success-badge"
                              >
                                <Icon
                                  name="Check"
                                  className="w-3.5 h-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>Uploaded (Pending Review)</span>
                              </span>
                            ))}
                          {item.status === 'error' && (
                            <div className="flex items-center gap-2">
                              <span
                                className="text-xs text-[var(--color-error-text,#dc2626)] flex items-center gap-1 font-medium"
                                data-testid="upload-error-badge"
                              >
                                <Icon name="AlertTriangle" className="w-3.5 h-3.5 shrink-0" />
                                <span>{itemRetryable ? 'Failed' : 'Invalid file'}</span>
                              </span>
                              {itemRetryable && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => handleRetry(item.id)}
                                  data-testid={`retry-upload-${item.id}`}
                                  srContext={`upload for ${item.filename}`}
                                  className="gap-1 px-2.5 border-[var(--color-error-text,#dc2626)] text-[var(--color-error-text,#dc2626)] hover:bg-red-50 dark:hover:bg-red-950/40"
                                >
                                  <Icon name="RotateCw" className="w-3.5 h-3.5 shrink-0" />
                                  <span>Retry</span>
                                </Button>
                              )}
                            </div>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => removeUploadItem(item.id)}
                            className="w-8 px-0 text-[var(--color-muted-text,#4b5563)] dark:text-stone-300 hover:text-stone-900 dark:hover:text-stone-100 shrink-0"
                            aria-label={`Remove ${item.filename}`}
                          >
                            <Icon name="X" className="w-4 h-4 shrink-0" />
                          </Button>
                        </div>
                      </div>

                      <p className="text-[11px] uppercase font-medium text-[var(--color-muted-text,#4b5563)] dark:text-stone-300 mt-0.5">
                        {item.formatLabel || 'IMG'}
                      </p>

                      {showCaptionInput ? (
                        <div className="mt-1.5">
                          <label htmlFor={`guest-photo-caption-${item.id}`} className="sr-only">
                            {`Caption for ${item.filename}`}
                          </label>
                          <Input
                            id={`guest-photo-caption-${item.id}`}
                            name={`caption-${item.id}`}
                            type="text"
                            maxLength={500}
                            value={item.caption ?? ''}
                            onChange={(e) => handleItemCaptionChange(item.id, e.target.value)}
                            placeholder="Add a caption (optional)..."
                            aria-invalid={hasItemError}
                            aria-describedby={hasItemError ? errorElementId : undefined}
                            data-testid="guest-photo-caption-input"
                            className="w-full text-xs py-1.5 px-2.5 rounded-lg bg-stone-50 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 text-stone-800 dark:text-stone-100 placeholder:text-[var(--color-muted-text,#4b5563)]"
                          />
                        </div>
                      ) : item.caption ? (
                        <p className="mt-1 text-xs text-stone-700 dark:text-stone-300 italic truncate">
                          &ldquo;{item.caption}&rdquo;
                        </p>
                      ) : null}
                    </div>
                  </div>

                  {item.status === 'uploading' && (
                    <UploadProgressBar value={item.progress} filename={item.filename} />
                  )}

                  {item.status === 'success' &&
                    (item.publishedLive ? (
                      <div
                        role="status"
                        aria-live="polite"
                        data-testid="upload-live-notice"
                        className="text-xs font-medium bg-emerald-500/10 text-[var(--color-status-success-text,#166534)] p-2 rounded-lg border border-emerald-500/30 flex items-center gap-1.5"
                      >
                        <Icon name="Check" className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          <span className="sr-only">{`${item.filename}: `}</span>
                          <span>
                            Published live! Your photo is now visible in the gallery and reception
                            slideshow.
                          </span>
                        </span>
                      </div>
                    ) : (
                      <UploadStatusNotice
                        data-testid="upload-pending-notice"
                        announce={!item.isRestoredReceipt && pendingReviewCount <= 1}
                      >
                        <span className="sr-only">{`${item.filename}: `}</span>
                        <span>
                          Saved for couple review. Reloading this page keeps your pending status
                          until moderation completes.
                        </span>
                      </UploadStatusNotice>
                    ))}

                  {item.status === 'error' && item.errorMessage && (
                    <UploadAlert
                      id={errorElementId}
                      showIcon
                      announce={errorCount <= 1}
                      recoveryHint={item.recoveryHint}
                      data-testid="upload-error-message"
                      className="rounded-lg bg-red-100/70 dark:bg-red-950/50 border border-red-200/80 dark:border-red-900/70 px-3 py-2"
                    >
                      {!item.errorMessage.includes(item.filename) && (
                        <span className="sr-only">{`${item.filename}: `}</span>
                      )}
                      <span>{item.errorMessage}</span>
                    </UploadAlert>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {stagedCount > 0 && (
        <div
          className="mt-4 p-4 rounded-xl border border-[var(--color-surface-border,#6b7280)] bg-stone-50 dark:bg-stone-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
          data-testid="staged-uploads-bar"
        >
          <div className="text-sm text-stone-800 dark:text-stone-100">
            <p className="font-semibold">
              {stagedCount === 1
                ? '1 photo staged and ready to upload'
                : `${stagedCount} photos staged and ready to upload`}
            </p>
            <p className="text-xs text-[var(--color-muted-text,#4b5563)] dark:text-stone-300 mt-0.5">
              {stagedBatchCount > 1
                ? `Uploads automatically in ${stagedBatchCount} batches of up to ${MAX_FILES_PER_BATCH} photos.`
                : 'Add optional per-photo captions above before uploading.'}
            </p>
          </div>
          <Button
            type="button"
            variant="primary"
            onClick={handleConfirmStagedUploads}
            data-testid="confirm-upload-btn"
            className="gap-2 shrink-0 w-full sm:w-auto justify-center"
          >
            <Icon name="Upload" className="w-4 h-4 shrink-0" />
            <span>
              {stagedCount === 1 ? 'Upload 1 Photo' : `Upload ${stagedCount} Photos`}
            </span>
          </Button>
        </div>
      )}
    </div>
  );
}
