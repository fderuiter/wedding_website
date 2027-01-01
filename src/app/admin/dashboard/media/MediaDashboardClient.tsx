'use client';
import {
  Fragment,
  memo,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import Link from 'next/link';
import { AdminViewState } from '@/components/admin/AdminViewState';
import {
  PhotoUploadQRModal,
  type PhotoQrLoadStatus,
} from '@/components/admin/PhotoUploadQRModal';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { Switch } from '@/components/ui/Switch';
import { FormGroup, Label, Input, Checkbox } from '@/components/ui/forms';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import { apiClient, getResponsePaginationMeta } from '@/lib/apiClient';
import { type MediaDTO } from '@/features/media';
import {
  formatExportBlockReasonLabel,
  type ExportBlockReason,
} from '@/utils/exportEligibility';
import { MediaImage } from '@/components/MediaImage';
import Dropzone from '@/components/Dropzone';
import EmptyState from '@/components/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { EnsureToastProvider, useToast } from '@/components/ui/ToastProvider';
import { triggerNativeExportDownload } from '@/utils/exportDownload';
import { resolveDualOriginQrUrls } from '@/utils/qrOrigin';

const MODERATION_LOAD_ERROR_MESSAGE = 'Unable to load guest photos waiting for review.';
const MODERATION_LOAD_TOAST_MESSAGE =
  'Unable to load guest photos waiting for review. Please retry.';
const QR_LOAD_TOAST_MESSAGE = 'Failed to load signed photo QR settings. Please retry.';
const QR_UNAVAILABLE_MESSAGE =
  'We could not load a signed guest upload link. Copying and printing are disabled so guests do not receive broken QR cards.';
const AUTO_APPROVE_ERROR_MESSAGE =
  'Unable to update auto-approval setting. Please try again.';
const QR_ROTATE_ERROR_MESSAGE =
  'Unable to rotate the guest photo QR link. Please try again.';

interface PendingPhoto {
  id: string;
  mediaId?: string;
  url: string;
  title?: string;
  uploaderName?: string;
  caption?: string;
  originalFilename?: string;
  createdAt: string | Date;
  status?: string;
  data?: any;
}

interface PendingModerationSnapshot {
  photos: PendingPhoto[];
  pendingCount: number;
  page: number;
  limit: number;
  totalPages: number;
}

interface BatchModerationItemResult {
  id: string;
  success: boolean;
  action?: string;
  error?: string;
}

interface PendingDraft {
  caption: string;
  uploaderName: string;
}

interface PendingSelectionMeta {
  page: number;
  title: string;
  uploaderName?: string;
}

function getPendingPhotoTitle(
  photo: PendingPhoto,
  draft?: PendingDraft,
  hasDraftEdit = false
): string {
  const photoData = photo.data || {};
  const caption = (draft ? draft.caption : String(photo.caption ?? photoData.caption ?? '')).trim();
  const uploaderName = (
    draft ? draft.uploaderName : String(photo.uploaderName ?? photoData.uploaderName ?? '')
  ).trim();
  return (
    caption ||
    (!hasDraftEdit ? photo.title || photoData.title || photoData.altText : undefined) ||
    (uploaderName ? `Photo by ${uploaderName}` : 'Guest Photo')
  );
}

function resolveMediaExportEligibility(
  m: MediaDTO,
  pendingMediaIdSet: ReadonlySet<string>
): { exportEligible: boolean; exportBlockReason: ExportBlockReason | null } {
  if (typeof m.exportEligible === 'boolean') {
    return {
      exportEligible: m.exportEligible,
      exportBlockReason: m.exportEligible ? null : m.exportBlockReason ?? 'hidden',
    };
  }
  if (!m.url || !m.url.trim()) {
    return { exportEligible: false, exportBlockReason: 'missing_url' };
  }
  if (m.isSample) {
    return { exportEligible: false, exportBlockReason: 'sample' };
  }
  if (
    !m.publishToGallery &&
    (m.moderationStatus === 'PENDING' || pendingMediaIdSet.has(m.id))
  ) {
    return { exportEligible: false, exportBlockReason: 'pending' };
  }
  if (!m.publishToGallery && m.moderationStatus === 'REJECTED') {
    return { exportEligible: false, exportBlockReason: 'rejected' };
  }
  if (m.publishToGallery === false && m.moderationStatus === 'APPROVED') {
    return { exportEligible: false, exportBlockReason: 'hidden' };
  }
  return { exportEligible: true, exportBlockReason: null };
}

interface PendingPhotoCardProps {
  photo: PendingPhoto;
  draft: PendingDraft | undefined;
  isSelected: boolean;
  isModerating: boolean;
  itemError: string | undefined;
  onToggleSelect: (id: string) => void;
  onUpdateDraft: (photo: PendingPhoto, patch: Partial<PendingDraft>) => void;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
}

const PendingPhotoCard = memo(function PendingPhotoCard({
  photo,
  draft,
  isSelected,
  isModerating,
  itemError,
  onToggleSelect,
  onUpdateDraft,
  onApprove,
  onReject,
}: PendingPhotoCardProps) {
  const photoData = photo.data || {};
  const imageUrl = photo.url || photoData.url;
  const hasDraftEdit = Boolean(draft);
  const draftCaption = draft ? draft.caption : String(photo.caption ?? photoData.caption ?? '');
  const draftUploaderName = draft
    ? draft.uploaderName
    : String(photo.uploaderName ?? photoData.uploaderName ?? '');
  const uploaderName = draftUploaderName.trim() || undefined;
  const caption = draftCaption.trim() || undefined;
  const title =
    caption ||
    (!hasDraftEdit ? photo.title || photoData.title || photoData.altText : undefined) ||
    (uploaderName ? `Photo by ${uploaderName}` : 'Guest Photo');
  const createdDate = photo.createdAt ? new Date(photo.createdAt).toLocaleString() : 'Recently';

  return (
    <div
      data-testid={`pending-photo-card-${photo.id}`}
      className={`p-4 rounded-xl border bg-white dark:bg-stone-950 shadow-sm flex flex-col justify-between transition-all ${
        itemError
          ? 'border-red-400 ring-2 ring-amber-500/70'
          : isSelected
            ? 'border-amber-500 ring-2 ring-amber-500/50'
            : 'border-stone-200 dark:border-stone-800'
      }`}
    >
      <div>
        <div className="relative h-40 w-full mb-3 overflow-hidden rounded-lg bg-stone-100 dark:bg-stone-900 border border-stone-200 dark:border-stone-800">
          <div className="absolute top-2 left-2 z-10 p-1 bg-white/80 dark:bg-stone-900/80 backdrop-blur rounded">
            <input
              type="checkbox"
              checked={isSelected}
              onChange={() => onToggleSelect(photo.id)}
              aria-label={`Select photo ${title} for batch action`}
              data-testid={`pending-checkbox-${photo.id}`}
              className="w-4 h-4 rounded border-stone-300 text-amber-500 focus:ring-amber-500 cursor-pointer"
            />
          </div>
          <MediaImage
            media={{ id: photo.id, url: imageUrl, altText: title }}
            fallbackUrl="/images/placeholder.png"
            fallbackAlt="Unlabelled media asset"
            className="object-cover w-full h-full"
          />
          {itemError ? (
            <span
              data-testid={`pending-error-badge-${photo.id}`}
              className="absolute top-2 right-2 px-2 py-0.5 text-[10px] font-bold uppercase rounded bg-red-700 text-white shadow"
            >
              Pending · Save Error
            </span>
          ) : (
            <span className="absolute top-2 right-2 px-2 py-0.5 text-[10px] font-bold uppercase rounded bg-amber-500 text-stone-900 shadow">
              Pending
            </span>
          )}
        </div>
        <div
          className="text-sm font-semibold text-stone-800 dark:text-stone-200 line-clamp-2 mb-1"
          title={title}
          data-testid={`pending-photo-title-${photo.id}`}
        >
          {title}
        </div>
        {uploaderName && (
          <div
            className="text-xs font-medium text-stone-700 dark:text-stone-300 mb-1 flex items-center gap-1"
            data-testid={`pending-photo-uploader-${photo.id}`}
          >
            <Icon name="Users" className="w-3 h-3 text-stone-500 dark:text-stone-400 shrink-0" />
            <span className="truncate">Uploaded by {uploaderName}</span>
          </div>
        )}
        <div className="text-xs text-stone-500 dark:text-stone-400 mb-3 flex items-center gap-1">
          <Icon name="Calendar" className="w-3 h-3 text-muted-text" />
          <span>Submitted {createdDate}</span>
        </div>

        <div className="space-y-2 mb-3">
          <div>
            <label
              htmlFor={`pending-caption-${photo.id}`}
              className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1"
            >
              Caption
            </label>
            <Input
              id={`pending-caption-${photo.id}`}
              type="text"
              maxLength={500}
              placeholder="Optional guest caption"
              value={draftCaption}
              onChange={(e) => onUpdateDraft(photo, { caption: e.target.value })}
              data-testid={`pending-caption-input-${photo.id}`}
            />
          </div>
          <div>
            <label
              htmlFor={`pending-uploader-${photo.id}`}
              className="block text-xs font-medium text-stone-700 dark:text-stone-300 mb-1"
            >
              Uploader Name
            </label>
            <Input
              id={`pending-uploader-${photo.id}`}
              type="text"
              maxLength={100}
              placeholder="Optional guest name"
              value={draftUploaderName}
              onChange={(e) => onUpdateDraft(photo, { uploaderName: e.target.value })}
              data-testid={`pending-uploader-input-${photo.id}`}
            />
          </div>
        </div>

        {itemError && (
          <p
            data-testid={`pending-item-error-${photo.id}`}
            className="text-xs text-red-700 dark:text-red-300 font-medium flex items-center gap-1 mb-3"
          >
            <Icon name="AlertTriangle" className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{itemError}</span>
          </p>
        )}
      </div>

      <div className="flex items-center gap-2 pt-3 border-t border-stone-100 dark:border-stone-900">
        <Button
          variant="success"
          size="sm"
          disabled={isModerating}
          busy={isModerating}
          data-testid={`approve-photo-${photo.id}`}
          onClick={() => onApprove(photo.id)}
          className="flex-1 flex items-center justify-center gap-1 text-xs py-2"
          aria-label={`Approve photo ${title}`}
        >
          <Icon name="Check" className="w-3.5 h-3.5" />
          Approve
        </Button>
        <Button
          variant="danger"
          size="sm"
          disabled={isModerating}
          busy={isModerating}
          data-testid={`reject-photo-${photo.id}`}
          onClick={() => onReject(photo.id)}
          className="flex-1 flex items-center justify-center gap-1 text-xs py-2"
          aria-label={`Reject photo ${title}`}
        >
          <Icon name="X" className="w-3.5 h-3.5" />
          Reject
        </Button>
      </div>
    </div>
  );
});

interface MediaCardProps {
  media: MediaDTO;
  exportEligible: boolean;
  exportBlockReason: ExportBlockReason | null;
  isPendingReview: boolean;
  isSelected: boolean;
  onToggleSelect: (id: string) => void;
  onEdit: (media: MediaDTO) => void | Promise<void>;
  onDelete: (id: string) => void;
}

const MediaCard = memo(function MediaCard({
  media: m,
  exportEligible,
  exportBlockReason,
  isPendingReview,
  isSelected,
  onToggleSelect,
  onEdit,
  onDelete,
}: MediaCardProps) {
  const blockReasonLabel = exportEligible
    ? undefined
    : formatExportBlockReasonLabel(exportBlockReason);

  return (
    <div
      className={`bg-white dark:bg-gray-800 p-4 rounded-xl shadow border flex flex-col relative ${
        isSelected ? 'ring-2 ring-primary border-primary' : ''
      }`}
    >
      <div
        className={`absolute top-2 left-2 z-10 p-1 backdrop-blur rounded ${
          exportEligible
            ? 'bg-white/80 dark:bg-gray-900/80'
            : 'bg-gray-100/90 dark:bg-gray-800/90'
        }`}
        title={blockReasonLabel}
      >
        <input
          type="checkbox"
          checked={isSelected}
          disabled={!exportEligible}
          onChange={() => onToggleSelect(m.id)}
          aria-label={
            exportEligible
              ? `Select media item ${m.altText || m.id}`
              : `${m.altText || m.id}: ${blockReasonLabel}`
          }
          data-testid={`media-checkbox-${m.id}`}
          className={`w-4 h-4 rounded border-gray-300 text-primary focus:ring-primary ${
            exportEligible
              ? 'cursor-pointer'
              : 'cursor-not-allowed opacity-60 bg-gray-200 dark:bg-gray-700'
          }`}
        />
      </div>

      <div className="relative h-32 w-full mb-4">
        <MediaImage
          media={m}
          fallbackUrl="/images/placeholder.png"
          fallbackAlt="Unlabelled media asset"
          className="object-cover w-full h-full rounded"
        />
        <div className="absolute top-2 right-2 flex flex-col items-end gap-1 z-10 pointer-events-none">
          {m.publishToGallery && (
            <StatusBadge
              tone="success"
              variant="solid"
              size="xs"
              data-testid={`gallery-published-badge-${m.id}`}
              className="font-bold uppercase shadow"
            >
              In Gallery
            </StatusBadge>
          )}
          {isPendingReview && (
            <StatusBadge
              tone="warning"
              variant="solid"
              size="xs"
              data-testid={`media-pending-badge-${m.id}`}
              className="font-bold uppercase shadow"
            >
              Pending Review
            </StatusBadge>
          )}
          {!m.publishToGallery && m.moderationStatus === 'APPROVED' && (
            <StatusBadge
              tone="neutral"
              variant="solid"
              size="xs"
              data-testid={`media-hidden-badge-${m.id}`}
              className="font-bold uppercase shadow"
            >
              Hidden
            </StatusBadge>
          )}
          {m.isSample && (
            <StatusBadge
              tone="info"
              variant="solid"
              size="xs"
              data-testid={`media-sample-badge-${m.id}`}
              className="font-bold uppercase shadow"
            >
              Sample
            </StatusBadge>
          )}
          {!exportEligible && (
            <StatusBadge
              tone="neutral"
              variant="solid"
              size="xs"
              data-testid={`media-export-excluded-badge-${m.id}`}
              title={blockReasonLabel}
              className="font-bold uppercase shadow"
            >
              Excluded from ZIP
            </StatusBadge>
          )}
        </div>
      </div>
      <div className="text-sm truncate mb-1" title={m.url}>
        {m.url}
      </div>
      <div className="text-sm text-gray-500 dark:text-gray-400 mb-1">
        {m.isDecorative ? 'Decorative' : m.altText || 'No Alt Text'}
      </div>
      {(m.caption || m.uploaderName) && (
        <div className="text-xs text-stone-600 dark:text-stone-300 mb-3 space-y-0.5">
          {m.caption && (
            <div className="truncate" data-testid={`media-card-caption-${m.id}`}>
              Caption: {m.caption}
            </div>
          )}
          {m.uploaderName && (
            <div className="truncate" data-testid={`media-card-uploader-${m.id}`}>
              By {m.uploaderName}
            </div>
          )}
        </div>
      )}
      <div className="mt-auto pt-2 flex justify-between gap-2">
        <Button
          variant="secondary"
          size="sm"
          aria-label={m.altText ? `Edit media: ${m.altText}` : 'Edit unnamed item'}
          onClick={() => onEdit(m)}
          data-testid={`edit-media-btn-${m.id}`}
          className="flex-1"
        >
          Edit
        </Button>
        <Button
          variant="danger"
          size="sm"
          aria-label={m.altText ? `Delete media: ${m.altText}` : 'Delete unnamed item'}
          onClick={() => onDelete(m.id)}
          className="flex-1"
        >
          Delete
        </Button>
      </div>
    </div>
  );
});

function extractActionErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (err && typeof err === 'object') {
    const maybeError = (err as { error?: unknown; message?: unknown }).error ??
      (err as { message?: unknown }).message;
    if (typeof maybeError === 'string' && maybeError.trim()) {
      return maybeError.trim();
    }
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  return fallback;
}

interface MediaEditorSnapshot {
  id: string;
  url: string;
  altText: string;
  caption: string;
  uploaderName: string;
  isDecorative: boolean;
  publishToGallery: boolean;
}

function buildMediaEditorSnapshot(media: Partial<MediaDTO>): MediaEditorSnapshot {
  return {
    id: media.id ?? '',
    url: media.url ?? '',
    altText: media.altText ?? '',
    caption: media.caption ?? '',
    uploaderName: media.uploaderName ?? '',
    isDecorative: Boolean(media.isDecorative),
    publishToGallery: Boolean(media.publishToGallery),
  };
}

function isMediaEditorDirty(
  current: Partial<MediaDTO>,
  initial: MediaEditorSnapshot | null
): boolean {
  if (!initial) return false;
  const now = buildMediaEditorSnapshot(current);
  return (
    now.id !== initial.id ||
    now.url !== initial.url ||
    now.altText !== initial.altText ||
    now.caption !== initial.caption ||
    now.uploaderName !== initial.uploaderName ||
    now.isDecorative !== initial.isDecorative ||
    now.publishToGallery !== initial.publishToGallery
  );
}

interface MediaDashboardContentProps {
  media: MediaDTO[];
  loading: boolean;
  page: number;
  totalPages: number;
  total: number;
  setPage: React.Dispatch<React.SetStateAction<number>>;
  pendingPhotos: PendingPhoto[];
  setPendingPhotos: React.Dispatch<React.SetStateAction<PendingPhoto[]>>;
  pendingPage: number;
  pendingLimit: number;
  pendingTotal: number;
  pendingTotalPages: number;
  setPendingTotal: React.Dispatch<React.SetStateAction<number>>;
  pendingStatus: PhotoQrLoadStatus;
  pendingError: string | null;
  fetchPendingPhotos: (_targetPage?: number) => Promise<void>;
  onRetryPendingPhotos: () => Promise<void>;
  drawerOpen: boolean;
  setDrawerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  a11yNotice: string;
  setA11yNotice: React.Dispatch<React.SetStateAction<string>>;
  assertiveA11yNotice: string;
  fetchMedia: (_targetPage?: number, _options?: { background?: boolean }) => Promise<void>;
  qrUploadUrl: string;
  qrActiveUploadUrl?: string;
  qrConfiguredUploadUrl?: string;
  qrTokenVersion: number;
  qrStatus: PhotoQrLoadStatus;
  qrError: string | null;
  autoApproveGuestPhotos: boolean;
  onToggleAutoApprove: () => Promise<void>;
  isUpdatingAutoApprove: boolean;
  onRotateQrToken: () => Promise<void>;
  isRotatingQrToken: boolean;
  onEnsureQrLoaded: () => Promise<void>;
}

function MediaDashboardContent({
  media,
  loading,
  page,
  totalPages,
  total,
  setPage,
  pendingPhotos,
  setPendingPhotos,
  pendingPage,
  pendingLimit,
  pendingTotal,
  pendingTotalPages,
  setPendingTotal,
  pendingStatus,
  pendingError,
  fetchPendingPhotos,
  onRetryPendingPhotos,
  drawerOpen,
  setDrawerOpen,
  a11yNotice,
  setA11yNotice,
  assertiveA11yNotice,
  fetchMedia,
  qrUploadUrl,
  qrActiveUploadUrl,
  qrConfiguredUploadUrl,
  qrTokenVersion,
  qrStatus,
  qrError,
  autoApproveGuestPhotos,
  onToggleAutoApprove,
  isUpdatingAutoApprove,
  onRotateQrToken,
  isRotatingQrToken,
  onEnsureQrLoaded,
}: MediaDashboardContentProps) {
  const [currentMedia, setCurrentMedia] = useState<Partial<MediaDTO>>({});
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const isSavingRef = useRef(false);
  const [initialMediaSnapshot, setInitialMediaSnapshot] = useState<MediaEditorSnapshot | null>(
    null
  );
  const isEditingRef = useRef(isEditing);
  const currentMediaRef = useRef(currentMedia);
  const initialMediaSnapshotRef = useRef(initialMediaSnapshot);
  useLayoutEffect(() => {
    isEditingRef.current = isEditing;
    currentMediaRef.current = currentMedia;
    initialMediaSnapshotRef.current = initialMediaSnapshot;
  }, [isEditing, currentMedia, initialMediaSnapshot]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedPendingIds, setSelectedPendingIds] = useState<string[]>([]);
  const [selectedPendingMeta, setSelectedPendingMeta] = useState<
    Record<string, PendingSelectionMeta>
  >({});
  const [offPageRejectDialogIds, setOffPageRejectDialogIds] = useState<string[] | null>(null);
  const [pendingEdits, setPendingEdits] = useState<Record<string, PendingDraft>>({});
  const pendingEditsRef = useRef<Record<string, PendingDraft>>(pendingEdits);
  useLayoutEffect(() => {
    pendingEditsRef.current = pendingEdits;
  }, [pendingEdits]);
  const [pendingItemErrors, setPendingItemErrors] = useState<Record<string, string>>({});
  const [inFlightPendingIds, setInFlightPendingIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const inFlightPendingIdsRef = useRef<Set<string>>(new Set());
  const [isBatchModerating, setIsBatchModerating] = useState(false);
  const isBatchModeratingRef = useRef(false);
  const isBatchConfirmingRef = useRef(false);
  const [isExporting, setIsExporting] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const { confirm, addToast } = useToast();
  const { requestFocusHandoff } = useFocusHandoff();
  const moderationDrawerTriggerRef = useRef<HTMLButtonElement>(null);
  const addMediaButtonRef = useRef<HTMLButtonElement>(null);
  const editorUrlInputRef = useRef<HTMLInputElement>(null);
  const editorOriginRef = useRef<{ type: 'add' } | { type: 'edit'; mediaId: string } | null>(null);
  const prevPageButtonRef = useRef<HTMLButtonElement>(null);
  const nextPageButtonRef = useRef<HTMLButtonElement>(null);
  const pendingBoundaryHandoffRef = useRef<{
    direction: 'prev' | 'next';
    targetPage: number;
    hasStartedLoading: boolean;
  } | null>(null);

  useEffect(() => {
    const handoff = pendingBoundaryHandoffRef.current;
    if (!handoff) return;
    if (loading) {
      handoff.hasStartedLoading = true;
      return;
    }
    // Ignore a stale passive effect from the pre-click page flushing before
    // the new page's loading/page state commits.
    if (!handoff.hasStartedLoading && page !== handoff.targetPage) {
      return;
    }
    pendingBoundaryHandoffRef.current = null;
    if (handoff.direction === 'prev' && page >= totalPages && page > 1) {
      requestFocusHandoff(() => prevPageButtonRef.current);
    } else if (handoff.direction === 'next' && page <= 1 && totalPages > 1) {
      requestFocusHandoff(() => nextPageButtonRef.current);
    }
  }, [loading, page, totalPages, requestFocusHandoff]);

  const restoreEditorFocus = useCallback(() => {
    const origin = editorOriginRef.current;
    editorOriginRef.current = null;
    if (origin?.type === 'edit') {
      requestFocusHandoff(`[data-testid="edit-media-btn-${origin.mediaId}"]`, {
        fallback: () => addMediaButtonRef.current,
        timeoutMs: 0,
      });
    } else {
      requestFocusHandoff(() => addMediaButtonRef.current);
    }
  }, [requestFocusHandoff]);

  const isEditorCurrentlyDirty = useCallback((): boolean => {
    return (
      isEditingRef.current &&
      isMediaEditorDirty(currentMediaRef.current, initialMediaSnapshotRef.current)
    );
  }, []);

  const closeModerationDrawer = useCallback(() => {
    setDrawerOpen(false);
    requestFocusHandoff(() => moderationDrawerTriggerRef.current, {
      fallback: '[data-testid="toggle-moderation-drawer"]',
    });
  }, [requestFocusHandoff, setDrawerOpen]);

  const effectivePendingTotal = Math.max(pendingTotal, pendingPhotos.length);

  const visiblePendingIdSet = useMemo(
    () => new Set(pendingPhotos.map((p) => p.id)),
    [pendingPhotos]
  );
  const pendingMediaIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const p of pendingPhotos) {
      if (typeof p.mediaId === 'string' && p.mediaId.trim() !== '') {
        set.add(p.mediaId);
      }
      const nestedMediaId = p.data?.mediaId;
      if (typeof nestedMediaId === 'string' && nestedMediaId.trim() !== '') {
        set.add(nestedMediaId);
      }
    }
    return set;
  }, [pendingPhotos]);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedPendingIdSet = useMemo(
    () => new Set(selectedPendingIds),
    [selectedPendingIds]
  );
  const allPagePendingSelected = useMemo(
    () =>
      pendingPhotos.length > 0 &&
      pendingPhotos.every((p) => selectedPendingIdSet.has(p.id)),
    [pendingPhotos, selectedPendingIdSet]
  );
  const onPageSelectedPendingIds = useMemo(
    () => selectedPendingIds.filter((id) => visiblePendingIdSet.has(id)),
    [selectedPendingIds, visiblePendingIdSet]
  );
  const offPageSelectedPendingIds = useMemo(
    () => selectedPendingIds.filter((id) => !visiblePendingIdSet.has(id)),
    [selectedPendingIds, visiblePendingIdSet]
  );

  const recordPendingPhotosMeta = useCallback(
    (photosToRecord: PendingPhoto[]) => {
      if (photosToRecord.length === 0) return;
      setSelectedPendingMeta((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const photo of photosToRecord) {
          const title = getPendingPhotoTitle(photo);
          const uploaderName =
            String(photo.uploaderName ?? photo.data?.uploaderName ?? '').trim() || undefined;
          const existing = next[photo.id];
          if (
            !existing ||
            existing.page !== pendingPage ||
            existing.title !== title ||
            existing.uploaderName !== uploaderName
          ) {
            next[photo.id] = { page: pendingPage, title, uploaderName };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [pendingPage]
  );

  const scheduleModerationFocusHandoff = useCallback(
    (removedIds: string[]) => {
      const removedSet = new Set(removedIds);
      const firstRemovedIdx = pendingPhotos.findIndex((p) => removedSet.has(p.id));
      const remainingOnPage = pendingPhotos.filter((p) => !removedSet.has(p.id));
      const nextCard =
        firstRemovedIdx >= 0 && remainingOnPage.length > 0
          ? remainingOnPage[Math.min(firstRemovedIdx, remainingOnPage.length - 1)]
          : remainingOnPage[0];

      const resolveFallbackTarget = (): HTMLElement | null => {
        if (typeof document === 'undefined') return null;
        return (
          document.querySelector<HTMLElement>('[data-testid^="approve-photo-"]') ??
          document.querySelector<HTMLElement>('[data-testid="moderation-recover-page-btn"]:not(:disabled)') ??
          document.querySelector<HTMLElement>('[data-testid="moderation-prev-page-btn"]:not(:disabled)') ??
          document.querySelector<HTMLElement>('[data-testid="moderation-next-page-btn"]:not(:disabled)') ??
          document.querySelector<HTMLElement>('[data-testid="empty-moderation-queue"]') ??
          document.querySelector<HTMLElement>('[data-testid="toggle-moderation-drawer"]')
        );
      };

      requestFocusHandoff(
        nextCard ? `[data-testid="approve-photo-${nextCard.id}"]` : resolveFallbackTarget,
        { fallback: resolveFallbackTarget }
      );
    },
    [pendingPhotos, requestFocusHandoff]
  );

  const announcePoliteStatus = useCallback(
    (message: string) => {
      setA11yNotice((prev) => (prev === message ? `${message} ` : message));
    },
    [setA11yNotice]
  );

  const clearPendingItemError = useCallback((id: string) => {
    setPendingItemErrors((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const lockPendingIds = useCallback((ids: string[]): boolean => {
    if (ids.length === 0) return false;
    if (isBatchModeratingRef.current) return false;
    if (ids.some((id) => inFlightPendingIdsRef.current.has(id))) return false;
    for (const id of ids) {
      inFlightPendingIdsRef.current.add(id);
    }
    setInFlightPendingIds(new Set(inFlightPendingIdsRef.current));
    return true;
  }, []);

  const unlockPendingIds = useCallback((ids: string[]) => {
    let changed = false;
    for (const id of ids) {
      if (inFlightPendingIdsRef.current.delete(id)) {
        changed = true;
      }
    }
    if (changed) {
      setInFlightPendingIds(new Set(inFlightPendingIdsRef.current));
    }
  }, []);

  const reconcilePendingAfterRemoval = useCallback(
    async (removedIds: string[]) => {
      if (removedIds.length === 0) return;
      const removedSet = new Set(removedIds);
      const uniqueRemovedCount = removedSet.size;
      const removedVisibleCount = pendingPhotos.filter((p) => removedSet.has(p.id)).length;
      const hasOffPageRemoval = removedVisibleCount < uniqueRemovedCount;
      const nextTotal = Math.max(0, effectivePendingTotal - uniqueRemovedCount);
      const safeLimit = Math.max(1, pendingLimit);
      const nextTotalPages = nextTotal > 0 ? Math.ceil(nextTotal / safeLimit) : 0;
      const hadOffPageItems =
        hasOffPageRemoval ||
        effectivePendingTotal > pendingPhotos.length ||
        pendingTotalPages > 1 ||
        pendingPage > 1;

      if (removedVisibleCount > 0) {
        setPendingPhotos((prev) => prev.filter((p) => !removedSet.has(p.id)));
      }
      setPendingTotal(nextTotal);

      if (hadOffPageItems && nextTotal > 0) {
        const targetModerationPage = Math.min(pendingPage, nextTotalPages);
        await fetchPendingPhotos(targetModerationPage);
      }
    },
    [
      effectivePendingTotal,
      fetchPendingPhotos,
      pendingLimit,
      pendingPage,
      pendingPhotos,
      pendingTotalPages,
      setPendingPhotos,
      setPendingTotal,
    ]
  );

  const handleOpenQrModal = () => {
    setQrModalOpen(true);
    void onEnsureQrLoaded();
  };

  const updatePendingDraft = useCallback(
    (photo: PendingPhoto, patch: Partial<PendingDraft>) => {
      const prevSnapshot = pendingEditsRef.current;
      const prevBase = prevSnapshot[photo.id] ?? {
        caption: String(photo.caption ?? photo.data?.caption ?? ''),
        uploaderName: String(photo.uploaderName ?? photo.data?.uploaderName ?? ''),
      };
      pendingEditsRef.current = {
        ...prevSnapshot,
        [photo.id]: {
          ...prevBase,
          ...patch,
        },
      };
      setPendingEdits((prev) => {
        const base = prev[photo.id] ?? {
          caption: String(photo.caption ?? photo.data?.caption ?? ''),
          uploaderName: String(photo.uploaderName ?? photo.data?.uploaderName ?? ''),
        };
        return {
          ...prev,
          [photo.id]: {
            ...base,
            ...patch,
          },
        };
      });
    },
    []
  );

  const handleApprove = useCallback(
    async (id: string) => {
      if (!lockPendingIds([id])) return;
      try {
        const draftOverride = pendingEditsRef.current[id];
        const payload = draftOverride
          ? {
            id,
            action: 'approve',
            caption: draftOverride.caption,
            uploaderName: draftOverride.uploaderName,
          }
          : { id, action: 'approve' };
        await apiClient.patch('/api/admin/photos/moderation', payload);
        setSelectedPendingIds((prev) => prev.filter((i) => i !== id));
        setPendingEdits((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        clearPendingItemError(id);
        scheduleModerationFocusHandoff([id]);
        await reconcilePendingAfterRemoval([id]);
        announcePoliteStatus('Photo approved.');
        fetchMedia(page, { background: true });
      } catch (e) {
        console.error(e);
        const detail = extractActionErrorMessage(e, 'Unable to approve photo.');
        setPendingItemErrors((prev) => ({
          ...prev,
          [id]: 'Approval failed — retry below',
        }));
        addToast(`Failed to approve photo: ${detail}`, 'error');
        announcePoliteStatus(
          `Photo approval failed (${detail}). Item remains in the moderation queue for retry.`
        );
      } finally {
        unlockPendingIds([id]);
      }
    },
    [
      addToast,
      announcePoliteStatus,
      clearPendingItemError,
      fetchMedia,
      lockPendingIds,
      page,
      reconcilePendingAfterRemoval,
      scheduleModerationFocusHandoff,
      unlockPendingIds,
    ]
  );

  const handleReject = useCallback(
    async (id: string) => {
      if (!lockPendingIds([id])) return;
      try {
        const confirmed = await confirm(
          'Reject this photo? Rejecting permanently deletes the uploaded photo and cannot be undone.'
        );
        if (!confirmed) return;
        await apiClient.patch('/api/admin/photos/moderation', { id, action: 'reject' });
        setSelectedPendingIds((prev) => prev.filter((i) => i !== id));
        setPendingEdits((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        clearPendingItemError(id);
        scheduleModerationFocusHandoff([id]);
        await reconcilePendingAfterRemoval([id]);
        announcePoliteStatus('Photo rejected.');
        fetchMedia(page, { background: true });
      } catch (e) {
        console.error(e);
        const detail = extractActionErrorMessage(e, 'Unable to reject photo.');
        setPendingItemErrors((prev) => ({
          ...prev,
          [id]: 'Rejection failed — retry below',
        }));
        addToast(`Failed to reject photo: ${detail}`, 'error');
        announcePoliteStatus(
          `Photo rejection failed (${detail}). Item remains in the moderation queue for retry.`
        );
      } finally {
        unlockPendingIds([id]);
      }
    },
    [
      addToast,
      announcePoliteStatus,
      clearPendingItemError,
      confirm,
      fetchMedia,
      lockPendingIds,
      page,
      reconcilePendingAfterRemoval,
      scheduleModerationFocusHandoff,
      unlockPendingIds,
    ]
  );

  const parseBatchModerationOutcome = (
    rawRes: unknown,
    requestedIds: string[]
  ): {
    succeededIds: string[];
    failedMap: Record<string, string>;
  } => {
    const envelope =
      rawRes && typeof rawRes === 'object'
        ? (rawRes as {
          failedCount?: unknown;
          succeededCount?: unknown;
          results?: unknown;
          data?: {
            failedCount?: unknown;
            succeededCount?: unknown;
            results?: unknown;
          };
        })
        : undefined;
    const inner =
      envelope?.data && typeof envelope.data === 'object' ? envelope.data : envelope;
    const rawResults = Array.isArray(inner?.results)
      ? (inner!.results as BatchModerationItemResult[])
      : Array.isArray(envelope?.results)
        ? (envelope!.results as BatchModerationItemResult[])
        : undefined;

    if (rawResults) {
      const succeededIds: string[] = [];
      const failedMap: Record<string, string> = {};
      for (const item of rawResults) {
        if (!item || typeof item.id !== 'string') continue;
        if (item.success) {
          succeededIds.push(item.id);
        } else {
          failedMap[item.id] =
            typeof item.error === 'string' && item.error.trim()
              ? item.error.trim()
              : 'Moderation request failed';
        }
      }
      return { succeededIds, failedMap };
    }

    const failedCount =
      typeof inner?.failedCount === 'number'
        ? inner.failedCount
        : typeof envelope?.failedCount === 'number'
          ? envelope.failedCount
          : 0;

    if (failedCount > 0) {
      const failedMap: Record<string, string> = {};
      for (const id of requestedIds) {
        failedMap[id] = 'Moderation request failed';
      }
      return { succeededIds: [], failedMap };
    }

    return { succeededIds: requestedIds, failedMap: {} };
  };

  const handleBatchApprove = async (idsToApprove: string[] = selectedPendingIds) => {
    if (idsToApprove.length === 0) return;
    if (isBatchModeratingRef.current || idsToApprove.some((id) => inFlightPendingIdsRef.current.has(id))) {
      return;
    }
    isBatchModeratingRef.current = true;
    setIsBatchModerating(true);
    for (const id of idsToApprove) {
      inFlightPendingIdsRef.current.add(id);
    }
    setInFlightPendingIds(new Set(inFlightPendingIdsRef.current));
    try {
      const batchPendingEdits: Record<string, { caption: string; uploaderName: string }> = {};
      for (const id of idsToApprove) {
        if (pendingEdits[id] !== undefined) {
          batchPendingEdits[id] = pendingEdits[id];
        }
      }
      const payload =
        Object.keys(batchPendingEdits).length > 0
          ? { ids: idsToApprove, action: 'approve', pendingEdits: batchPendingEdits }
          : { ids: idsToApprove, action: 'approve' };
      const res = await apiClient.post('/api/admin/photos/moderation/batch', payload);
      const { succeededIds, failedMap } = parseBatchModerationOutcome(res, idsToApprove);
      const succeededSet = new Set(succeededIds);
      const failedIds = Object.keys(failedMap);

      if (succeededIds.length > 0) {
        setSelectedPendingIds((prev) => prev.filter((id) => !succeededSet.has(id)));
        setPendingEdits((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const id of succeededIds) {
            if (id in next) {
              delete next[id];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        setPendingItemErrors((prev) => {
          const next = { ...prev };
          for (const id of succeededIds) {
            delete next[id];
          }
          return next;
        });
        if (failedIds.length === 0) {
          scheduleModerationFocusHandoff(succeededIds);
        }
        await reconcilePendingAfterRemoval(succeededIds);
        fetchMedia(page, { background: true });
      }

      if (failedIds.length > 0) {
        setPendingItemErrors((prev) => {
          const next = { ...prev };
          for (const id of failedIds) {
            next[id] = 'Approval failed — retry below';
          }
          return next;
        });
        setSelectedPendingIds((prev) => Array.from(new Set([...prev, ...failedIds])));
        const noun = failedIds.length === 1 ? 'photo' : 'photos';
        const remainClause =
          failedIds.length === 1 ? 'Failed item remains selected.' : 'Failed items remain selected.';
        addToast(
          `${failedIds.length} ${noun} in batch could not be approved. ${remainClause}`,
          'error'
        );
        announcePoliteStatus(
          `Batch approval finished with ${succeededIds.length} approved and ${failedIds.length} failed. Failed ${noun} remain visible and selected in the moderation drawer for retry.`
        );
      } else {
        announcePoliteStatus(`Successfully approved ${succeededIds.length} photo(s).`);
      }
    } catch (e) {
      console.error(e);
      const detail = extractActionErrorMessage(e, 'Unable to approve selected photos.');
      setPendingItemErrors((prev) => {
        const next = { ...prev };
        for (const id of idsToApprove) {
          next[id] = 'Approval failed — retry below';
        }
        return next;
      });
      addToast(`Failed to approve selected photos: ${detail}`, 'error');
      announcePoliteStatus(
        `Batch photo approval failed (${detail}). Selected photos remain in the moderation drawer for retry.`
      );
    } finally {
      isBatchModeratingRef.current = false;
      setIsBatchModerating(false);
      unlockPendingIds(idsToApprove);
    }
  };

  const executeBatchReject = async (idsToReject: string[]) => {
    if (idsToReject.length === 0) return;
    if (isBatchModeratingRef.current || idsToReject.some((id) => inFlightPendingIdsRef.current.has(id))) {
      return;
    }
    isBatchModeratingRef.current = true;
    setIsBatchModerating(true);
    for (const id of idsToReject) {
      inFlightPendingIdsRef.current.add(id);
    }
    setInFlightPendingIds(new Set(inFlightPendingIdsRef.current));
    try {
      const res = await apiClient.post('/api/admin/photos/moderation/batch', {
        ids: idsToReject,
        action: 'reject',
      });
      const { succeededIds, failedMap } = parseBatchModerationOutcome(res, idsToReject);
      const succeededSet = new Set(succeededIds);
      const failedIds = Object.keys(failedMap);

      if (succeededIds.length > 0) {
        setSelectedPendingIds((prev) => prev.filter((id) => !succeededSet.has(id)));
        setPendingEdits((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const id of succeededIds) {
            if (id in next) {
              delete next[id];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        setPendingItemErrors((prev) => {
          const next = { ...prev };
          for (const id of succeededIds) {
            delete next[id];
          }
          return next;
        });
        if (failedIds.length === 0) {
          scheduleModerationFocusHandoff(succeededIds);
        }
        await reconcilePendingAfterRemoval(succeededIds);
        fetchMedia(page, { background: true });
      }

      if (failedIds.length > 0) {
        setPendingItemErrors((prev) => {
          const next = { ...prev };
          for (const id of failedIds) {
            next[id] = 'Rejection failed — retry below';
          }
          return next;
        });
        setSelectedPendingIds((prev) => Array.from(new Set([...prev, ...failedIds])));
        const noun = failedIds.length === 1 ? 'photo' : 'photos';
        const remainClause =
          failedIds.length === 1 ? 'Failed item remains selected.' : 'Failed items remain selected.';
        addToast(
          `${failedIds.length} ${noun} in batch could not be rejected. ${remainClause}`,
          'error'
        );
        announcePoliteStatus(
          `Batch rejection finished with ${succeededIds.length} removed and ${failedIds.length} failed. Failed ${noun} remain visible and selected in the moderation drawer for retry.`
        );
      } else {
        announcePoliteStatus(`Rejected ${succeededIds.length} photo(s).`);
      }
    } catch (e) {
      console.error(e);
      const detail = extractActionErrorMessage(e, 'Unable to reject selected photos.');
      setPendingItemErrors((prev) => {
        const next = { ...prev };
        for (const id of idsToReject) {
          next[id] = 'Rejection failed — retry below';
        }
        return next;
      });
      addToast(`Failed to reject selected photos: ${detail}`, 'error');
      announcePoliteStatus(
        `Batch photo rejection failed (${detail}). Selected photos remain in the moderation drawer for retry.`
      );
    } finally {
      isBatchModeratingRef.current = false;
      setIsBatchModerating(false);
      unlockPendingIds(idsToReject);
    }
  };

  const handleBatchReject = async (idsToReject: string[] = selectedPendingIds) => {
    if (
      idsToReject.length === 0 ||
      isBatchModeratingRef.current ||
      isBatchConfirmingRef.current ||
      idsToReject.some((id) => inFlightPendingIdsRef.current.has(id))
    ) {
      return;
    }
    const hasOffPageItems = idsToReject.some((id) => !visiblePendingIdSet.has(id));
    if (hasOffPageItems) {
      setOffPageRejectDialogIds(idsToReject);
      return;
    }
    isBatchConfirmingRef.current = true;
    let confirmed = false;
    try {
      confirmed = await confirm(
        `Reject ${idsToReject.length} selected photo(s)? Rejecting permanently deletes the uploaded photos and cannot be undone.`
      );
    } finally {
      isBatchConfirmingRef.current = false;
    }
    if (!confirmed) return;
    await executeBatchReject(idsToReject);
  };

  const toggleSelectPendingPhoto = useCallback(
    (id: string) => {
      const target = pendingPhotos.find((p) => p.id === id);
      if (target) {
        recordPendingPhotosMeta([target]);
      }
      setSelectedPendingIds((prev) =>
        prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
      );
    },
    [pendingPhotos, recordPendingPhotosMeta]
  );

  const toggleSelectAllPendingPhotos = useCallback(() => {
    if (pendingPhotos.length === 0) return;
    if (allPagePendingSelected) {
      setSelectedPendingIds((prev) => prev.filter((id) => !visiblePendingIdSet.has(id)));
    } else {
      recordPendingPhotosMeta(pendingPhotos);
      const pageIds = pendingPhotos.map((p) => p.id);
      setSelectedPendingIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    }
  }, [allPagePendingSelected, pendingPhotos, recordPendingPhotosMeta, visiblePendingIdSet]);

  const handleClearOffPagePending = () => {
    setSelectedPendingIds((prev) => prev.filter((id) => visiblePendingIdSet.has(id)));
    announcePoliteStatus('Cleared off-page pending photo selections.');
  };

  const handleUploadSuccess = (url: string, file: File) => {
    setCurrentMedia(prev => ({
      ...prev,
      url,
      altText: (!prev.isDecorative && (!prev.altText || prev.altText.trim() === '')) ? file.name : prev.altText,
    }));
  };

  const handleSave = async () => {
    if (isSavingRef.current) return;
    isSavingRef.current = true;
    setIsSaving(true);
    try {
      if (currentMedia.id) {
        await apiClient.put(`/api/media/${currentMedia.id}`, currentMedia);
      } else {
        const createPayload: Record<string, unknown> = { ...currentMedia };
        if (typeof createPayload.caption === 'string' && !createPayload.caption.trim()) {
          delete createPayload.caption;
        }
        if (typeof createPayload.uploaderName === 'string' && !createPayload.uploaderName.trim()) {
          delete createPayload.uploaderName;
        }
        await apiClient.post('/api/media', createPayload);
      }
      setIsEditing(false);
      setInitialMediaSnapshot(null);
      restoreEditorFocus();
      announcePoliteStatus('Media item saved successfully.');
      fetchMedia(page, { background: true });
      if (currentMedia.id && currentMedia.publishToGallery === true) {
        const approvedPendingIds = pendingPhotos
          .filter(
            (p) =>
              p.id === currentMedia.id ||
              p.mediaId === currentMedia.id ||
              p.data?.mediaId === currentMedia.id
          )
          .map((p) => p.id);
        if (approvedPendingIds.length > 0) {
          const approvedPendingIdSet = new Set(approvedPendingIds);
          setSelectedPendingIds((prev) =>
            prev.filter((pid) => !approvedPendingIdSet.has(pid))
          );
          await reconcilePendingAfterRemoval(approvedPendingIds);
        }
      }
    } catch (e) {
      console.error(e);
      const detail = extractActionErrorMessage(e, 'Unable to save media changes.');
      addToast(`Failed to save media: ${detail}`, 'error');
      announcePoliteStatus(
        `Media save failed (${detail}). Edit form remains open so you can review and retry.`
      );
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const openCreateMediaForm = useCallback(() => {
    const nextDraft: Partial<MediaDTO> = { url: '', altText: '', isDecorative: false };
    setCurrentMedia(nextDraft);
    setInitialMediaSnapshot(buildMediaEditorSnapshot(nextDraft));
    editorOriginRef.current = { type: 'add' };
    setIsEditing(true);
    requestFocusHandoff(() => editorUrlInputRef.current);
  }, [requestFocusHandoff]);

  const handleOpenCreateMedia = useCallback(() => {
    if (isSavingRef.current) return;
    if (isEditorCurrentlyDirty()) {
      void confirm('Discard unsaved media changes?').then((confirmed) => {
        if (!confirmed || isSavingRef.current) return;
        openCreateMediaForm();
      });
      return;
    }
    openCreateMediaForm();
  }, [confirm, isEditorCurrentlyDirty, openCreateMediaForm]);

  const openEditMediaForm = useCallback(
    (m: MediaDTO) => {
      const nextDraft: Partial<MediaDTO> = {
        ...m,
        caption: m.caption ?? '',
        uploaderName: m.uploaderName ?? '',
      };
      setCurrentMedia(nextDraft);
      setInitialMediaSnapshot(buildMediaEditorSnapshot(nextDraft));
      editorOriginRef.current = { type: 'edit', mediaId: m.id };
      setIsEditing(true);
      requestFocusHandoff(() => editorUrlInputRef.current);
    },
    [requestFocusHandoff]
  );

  const handleEditMedia = useCallback(
    (m: MediaDTO) => {
      if (isSavingRef.current) return;
      if (isEditorCurrentlyDirty()) {
        void confirm('Discard unsaved media changes?').then((confirmed) => {
          if (!confirmed || isSavingRef.current) return;
          openEditMediaForm(m);
        });
        return;
      }
      openEditMediaForm(m);
    },
    [confirm, isEditorCurrentlyDirty, openEditMediaForm]
  );

  const closeEditorForm = useCallback(() => {
    setIsEditing(false);
    setInitialMediaSnapshot(null);
    restoreEditorFocus();
  }, [restoreEditorFocus]);

  const handleCancelEdit = useCallback(() => {
    if (isSavingRef.current) return;
    if (isEditorCurrentlyDirty()) {
      void confirm('Discard unsaved media changes?').then((confirmed) => {
        if (!confirmed || isSavingRef.current) return;
        closeEditorForm();
      });
      return;
    }
    closeEditorForm();
  }, [closeEditorForm, confirm, isEditorCurrentlyDirty]);

  const handleDelete = useCallback(
    async (id: string) => {
      const confirmed = await confirm('Delete this media? It may break references.');
      if (!confirmed) return;
      try {
        await apiClient.delete(`/api/media/${id}`);
        setSelectedIds((prev) => prev.filter((i) => i !== id));

        const matchingPendingIds = pendingPhotos
          .filter((p) => p.id === id || p.mediaId === id || p.data?.mediaId === id)
          .map((p) => p.id);
        const pruneSet = new Set([id, ...matchingPendingIds]);

        setSelectedPendingIds((prev) => prev.filter((pid) => !pruneSet.has(pid)));
        setPendingEdits((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const pid of pruneSet) {
            if (pid in next) {
              delete next[pid];
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        setPendingItemErrors((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const pid of pruneSet) {
            if (pid in next) {
              delete next[pid];
              changed = true;
            }
          }
          return changed ? next : prev;
        });

        if (matchingPendingIds.length > 0) {
          await reconcilePendingAfterRemoval(matchingPendingIds);
        } else {
          setPendingPhotos((prev) => prev.filter((p) => !pruneSet.has(p.id)));
        }

        announcePoliteStatus('Media asset deleted.');

        if (media.length === 1 && page > 1) {
          setPage((p) => p - 1);
        } else {
          fetchMedia(page, { background: true });
        }
      } catch (e) {
        console.error(e);
        const detail = extractActionErrorMessage(e, 'Unable to delete media asset.');
        addToast(detail, 'error');
        announcePoliteStatus(
          `Media deletion blocked (${detail}). The item remains in the media library.`
        );
      }
    },
    [
      addToast,
      announcePoliteStatus,
      confirm,
      fetchMedia,
      media.length,
      page,
      pendingPhotos,
      reconcilePendingAfterRemoval,
      setPage,
      setPendingPhotos,
    ]
  );

  const pageMediaEligibility = useMemo(
    () =>
      media.map((m) => ({
        media: m,
        ...resolveMediaExportEligibility(m, pendingMediaIdSet),
        isPendingReview:
          !m.publishToGallery &&
          (m.moderationStatus === 'PENDING' || pendingMediaIdSet.has(m.id)),
      })),
    [media, pendingMediaIdSet]
  );

  const eligiblePageMedia = useMemo(
    () => pageMediaEligibility.filter((entry) => entry.exportEligible).map((entry) => entry.media),
    [pageMediaEligibility]
  );

  const eligiblePageIdSet = useMemo(
    () => new Set(eligiblePageMedia.map((m) => m.id)),
    [eligiblePageMedia]
  );

  const allEligiblePageSelected = useMemo(
    () =>
      eligiblePageMedia.length > 0 &&
      eligiblePageMedia.every((m) => selectedIdSet.has(m.id)),
    [eligiblePageMedia, selectedIdSet]
  );

  const excludedPageCount = pageMediaEligibility.length - eligiblePageMedia.length;

  const toggleSelectMedia = useCallback(
    (id: string) => {
      if (!eligiblePageIdSet.has(id)) {
        return;
      }
      setSelectedIds((prev) =>
        prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
      );
    },
    [eligiblePageIdSet]
  );

  const toggleSelectAllPage = useCallback(() => {
    if (eligiblePageMedia.length === 0) return;
    if (allEligiblePageSelected) {
      setSelectedIds((prev) => prev.filter((id) => !eligiblePageIdSet.has(id)));
    } else {
      setSelectedIds((prev) =>
        Array.from(new Set([...prev, ...eligiblePageMedia.map((m) => m.id)]))
      );
    }
  }, [allEligiblePageSelected, eligiblePageIdSet, eligiblePageMedia]);

  const handleExportZip = async (targetIds?: string[]) => {
    setIsExporting(true);
    try {
      const hasTargetIds = Boolean(targetIds && targetIds.length > 0);
      const filename = hasTargetIds ? 'selected-media.zip' : 'media-export.zip';
      await triggerNativeExportDownload({
        url: '/api/media/export',
        filename,
        payload: hasTargetIds ? { ids: targetIds } : undefined,
      });
    } catch (e) {
      console.error('Failed to export media archive:', e);
      const detail = extractActionErrorMessage(e, '');
      const errorMessage = detail
        ? /failed to export media archive/i.test(detail)
          ? detail
          : `Failed to export media archive: ${detail}. Please retry the download.`
        : 'Failed to export media archive. Please retry the download.';
      addToast(errorMessage, 'error');
      announcePoliteStatus(errorMessage);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="py-10 px-4 sm:px-6 max-w-7xl mx-auto">
      <LiveStatusRegion
        politeness="polite"
        visuallyHidden
        data-testid="moderation-announcer"
      >
        {a11yNotice}
      </LiveStatusRegion>
      {assertiveA11yNotice && (
        <LiveStatusRegion
          politeness="assertive"
          visuallyHidden
          data-testid="media-error-announcer"
        >
          {assertiveA11yNotice}
        </LiveStatusRegion>
      )}

      <div className="flex flex-wrap justify-between items-center gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-extrabold text-primary">Media Library</h1>
          <p className="text-sm text-stone-500 dark:text-stone-400 mt-1">
            Manage photo gallery assets and inspect guest upload submissions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-800">
            <span
              id="auto-approve-guest-photos-label"
              className="text-xs sm:text-sm font-semibold text-stone-800 dark:text-stone-100"
            >
              Auto-Approve Uploads
            </span>
            <Switch
              checked={autoApproveGuestPhotos}
              aria-labelledby="auto-approve-guest-photos-label"
              disabled={isUpdatingAutoApprove}
              tone="success"
              size="md"
              onCheckedChange={() => {
                void onToggleAutoApprove();
              }}
              data-testid="auto-approve-guest-photos-toggle"
            />
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={handleOpenQrModal}
            data-testid="open-photo-qr-modal-btn"
            className="flex items-center gap-2"
          >
            <Icon name="Share2" className="w-4 h-4" aria-hidden="true" />
            <span>Upload QR &amp; Cards</span>
          </Button>

          <Link
            href="/photos/slideshow"
            data-testid="admin-launch-slideshow-link"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-800 text-stone-800 dark:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-700 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            <Icon name="Monitor" className="w-4 h-4" aria-hidden="true" />
            <span>Live Slideshow</span>
          </Link>

          {selectedIds.length > 0 && (
            <Button
              onClick={() => handleExportZip(selectedIds)}
              disabled={isExporting}
              variant="secondary"
              data-testid="export-selected-admin-btn"
            >
              Export Eligible ({selectedIds.length}) (.zip)
            </Button>
          )}

          <Button
            onClick={() => handleExportZip()}
            disabled={isExporting}
            variant="secondary"
            data-testid="export-all-admin-btn"
          >
            Export All (.zip)
          </Button>

          <Button
            ref={moderationDrawerTriggerRef}
            variant={drawerOpen ? 'primary' : 'outline'}
            onClick={() => setDrawerOpen(!drawerOpen)}
            aria-expanded={drawerOpen}
            aria-controls="moderation-drawer"
            data-testid="toggle-moderation-drawer"
            className="relative flex items-center gap-2"
          >
            <Icon name="Camera" className="w-4 h-4" />
            <span>Moderation Queue</span>
            {pendingStatus === 'error' ? (
              <span
                data-testid="pending-error-indicator"
                className="ml-1 inline-flex items-center gap-1 px-2 py-0.5 text-xs font-bold rounded-full bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-200 border border-rose-300 dark:border-rose-700"
                aria-label="Moderation queue failed to load"
              >
                <Icon name="AlertTriangle" className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Error</span>
              </span>
            ) : effectivePendingTotal > 0 ? (
              <span
                data-testid="pending-count-badge"
                className="ml-1 px-2 py-0.5 text-xs font-bold rounded-full bg-amber-500 text-stone-900"
              >
                {effectivePendingTotal}
              </span>
            ) : null}
          </Button>

          <Button
            ref={addMediaButtonRef}
            data-testid="add-media-btn"
            onClick={() => {
              void handleOpenCreateMedia();
            }}
          >
            Add Media
          </Button>
        </div>
      </div>

      {drawerOpen && (
        <div
          id="moderation-drawer"
          role="region"
          aria-label="Guest Photo Moderation Drawer"
          data-testid="moderation-drawer"
          className="mb-8 p-6 bg-stone-50 dark:bg-stone-900 border-2 border-amber-500/30 rounded-2xl shadow-lg transition-all"
        >
          <div className="flex justify-between items-center mb-6 pb-4 border-b border-stone-200 dark:border-stone-800">
            <div>
              <h2 className="text-xl font-bold text-stone-900 dark:text-stone-100 flex items-center gap-2">
                <Icon name="Camera" className="w-5 h-5 text-amber-500" />
                <span>Guest Photo Moderation</span>
              </h2>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
                Review and approve photos submitted by guests before public gallery rendering.
              </p>
            </div>

            <div className="flex items-center gap-3">
              <span
                className={`text-xs font-semibold px-3 py-1 rounded-full border ${
                  pendingStatus === 'error'
                    ? 'bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-200 border-rose-300 dark:border-rose-800'
                    : 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-800'
                }`}
                data-testid="pending-photo-counter"
              >
                {pendingStatus === 'error'
                  ? 'Unavailable'
                  : pendingStatus === 'loading' && pendingPhotos.length === 0
                    ? 'Loading...'
                    : `${effectivePendingTotal} Pending`}
              </span>
              <button
                type="button"
                onClick={closeModerationDrawer}
                className="text-muted-text hover:text-stone-600 dark:hover:text-stone-200 p-1 rounded-lg"
                aria-label="Close moderation drawer"
              >
                <Icon name="X" className="w-5 h-5" />
              </button>
            </div>
          </div>

          {pendingStatus === 'error' ? (
            <div
              role="alert"
              data-testid="moderation-queue-error"
              className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 p-4 flex flex-wrap items-center justify-between gap-4 text-rose-950 dark:text-rose-100"
            >
              <div className="flex items-start gap-3 min-w-0">
                <Icon
                  name="AlertTriangle"
                  className="w-5 h-5 mt-0.5 shrink-0 text-rose-700 dark:text-rose-300"
                  aria-hidden="true"
                />
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-rose-950 dark:text-rose-100">
                    {pendingError || MODERATION_LOAD_ERROR_MESSAGE}
                  </p>
                  <p className="text-xs text-rose-900 dark:text-rose-200">
                    Pending guest uploads may still be waiting for review. Retry to check the moderation queue.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void onRetryPendingPhotos();
                }}
                data-testid="retry-moderation-queue-btn"
                className="shrink-0 border-rose-300 dark:border-rose-700 text-rose-900 dark:text-rose-100 hover:bg-rose-100 dark:hover:bg-rose-900/50"
              >
                Retry
              </Button>
            </div>
          ) : pendingStatus === 'loading' && pendingPhotos.length === 0 ? (
            <div
              role="status"
              data-testid="moderation-queue-loading"
              className="text-center py-8 flex flex-col items-center justify-center gap-2 text-stone-600 dark:text-stone-300"
            >
              <Icon name="Loader2" className="w-6 h-6 animate-spin text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <p className="text-sm font-medium">Loading guest photos waiting for review...</p>
            </div>
          ) : pendingPhotos.length === 0 && effectivePendingTotal === 0 ? (
            <div
              className="text-center py-8 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-xl"
              data-testid="empty-moderation-queue"
              tabIndex={-1}
            >
              <Icon name="Check" className="w-10 h-10 text-emerald-500 mx-auto mb-2 opacity-80" />
              <p className="text-sm font-medium text-stone-700 dark:text-stone-300">
                All caught up! No guest photos waiting for review.
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4 p-3 rounded-xl bg-stone-100 dark:bg-stone-950 border border-stone-200 dark:border-stone-800">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pendingPhotos.length === 0 || isBatchModerating}
                  onClick={toggleSelectAllPendingPhotos}
                  data-testid="select-all-pending-btn"
                >
                  {allPagePendingSelected
                    ? 'Deselect Page Pending'
                    : 'Select Page Pending'}
                </Button>

                {selectedPendingIds.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span
                      data-testid="pending-selection-summary"
                      className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-stone-200/80 dark:bg-stone-800 text-stone-700 dark:text-stone-200"
                    >
                      {offPageSelectedPendingIds.length > 0
                        ? `${onPageSelectedPendingIds.length} on Page ${pendingPage} · ${offPageSelectedPendingIds.length} off-page`
                        : `${onPageSelectedPendingIds.length} selected on Page ${pendingPage}`}
                    </span>
                    {offPageSelectedPendingIds.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={handleClearOffPagePending}
                        data-testid="clear-off-page-pending-btn"
                        className="text-xs font-semibold text-amber-800 dark:text-amber-300 underline underline-offset-2"
                      >
                        Clear Off-Page
                      </Button>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="success"
                    size="sm"
                    disabled={selectedPendingIds.length === 0 || isBatchModerating}
                    busy={isBatchModerating}
                    onClick={() => handleBatchApprove()}
                    data-testid="batch-approve-btn"
                  >
                    Approve Selected ({selectedPendingIds.length})
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={selectedPendingIds.length === 0 || isBatchModerating}
                    busy={isBatchModerating}
                    onClick={() => handleBatchReject()}
                    data-testid="batch-reject-btn"
                  >
                    Reject Selected ({selectedPendingIds.length})
                  </Button>
                </div>
              </div>

              {pendingPhotos.length === 0 ? (
                <div
                  className="text-center py-8 px-4 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/60 dark:bg-amber-950/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  data-testid="empty-moderation-page-recovery"
                  tabIndex={-1}
                >
                  <p className="text-sm font-medium text-stone-800 dark:text-stone-200 mb-3">
                    No pending photos on Page {pendingPage}. {effectivePendingTotal} pending{' '}
                    {effectivePendingTotal === 1 ? 'photo remains' : 'photos remain'} on earlier pages.
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const resolvedTotalPages = Math.max(
                        1,
                        pendingTotalPages,
                        Math.ceil(effectivePendingTotal / Math.max(1, pendingLimit))
                      );
                      const targetPage = Math.max(1, Math.min(pendingPage, resolvedTotalPages));
                      void fetchPendingPhotos(targetPage);
                    }}
                    data-testid="moderation-recover-page-btn"
                  >
                    Go to Latest Page
                  </Button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" data-testid="pending-photos-list">
                  {pendingPhotos.map((photo) => (
                    <PendingPhotoCard
                      key={photo.id}
                      photo={photo}
                      draft={pendingEdits[photo.id]}
                      isSelected={selectedPendingIdSet.has(photo.id)}
                      isModerating={isBatchModerating || inFlightPendingIds.has(photo.id)}
                      itemError={pendingItemErrors[photo.id]}
                      onToggleSelect={toggleSelectPendingPhoto}
                      onUpdateDraft={updatePendingDraft}
                      onApprove={handleApprove}
                      onReject={handleReject}
                    />
                  ))}
                </div>
              )}

              {(pendingTotalPages > 1 ||
                effectivePendingTotal > pendingLimit ||
                (pendingPhotos.length === 0 && effectivePendingTotal > 0)) && (
                <div
                  data-testid="moderation-pagination-controls"
                  className="mt-6 pt-4 border-t border-stone-200 dark:border-stone-800 flex flex-wrap items-center justify-between gap-3 text-xs text-stone-600 dark:text-stone-300"
                >
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={pendingPage <= 1}
                    onClick={() => {
                      void fetchPendingPhotos(Math.max(1, pendingPage - 1));
                    }}
                    data-testid="moderation-prev-page-btn"
                    aria-label="Previous moderation page"
                  >
                    Previous
                  </Button>
                  <span
                    className="font-medium text-stone-700 dark:text-stone-200"
                    data-testid="moderation-pagination-summary"
                  >
                    {(() => {
                      const resolvedTotalPages = Math.max(
                        pendingTotalPages,
                        Math.ceil(effectivePendingTotal / Math.max(1, pendingLimit))
                      );
                      if (pendingPhotos.length === 0) {
                        return `Page ${pendingPage} of ${resolvedTotalPages} · Showing 0 of ${effectivePendingTotal} pending`;
                      }
                      const rangeStart = (pendingPage - 1) * pendingLimit + 1;
                      const rangeEnd = Math.min(
                        effectivePendingTotal,
                        rangeStart + pendingPhotos.length - 1
                      );
                      return `Page ${pendingPage} of ${resolvedTotalPages} · Showing ${rangeStart}–${rangeEnd} of ${effectivePendingTotal} pending`;
                    })()}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={
                      pendingPage >=
                      Math.max(
                        pendingTotalPages,
                        Math.ceil(effectivePendingTotal / Math.max(1, pendingLimit))
                      )
                    }
                    onClick={() => {
                      void fetchPendingPhotos(pendingPage + 1);
                    }}
                    data-testid="moderation-next-page-btn"
                    aria-label="Next moderation page"
                  >
                    Next Page
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {isEditing && (
        <div className="bg-white dark:bg-gray-800 p-6 rounded-xl shadow-lg mb-8 border border-primary dark:border-gray-700">
          <h2 className="text-2xl font-bold mb-4">{currentMedia.id ? 'Edit' : 'Create'} Media</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
            <div className="md:col-span-2">
              <Dropzone
                label="File Upload: Drag and drop an image file here, or click to browse"
                onUploadSuccess={handleUploadSuccess}
              />
            </div>
            <FormGroup>
              <Label>Image URL</Label>
              <Input
                ref={editorUrlInputRef}
                type="text"
                placeholder="https://... or /uploads/..."
                value={currentMedia.url || ''}
                onChange={e => setCurrentMedia({...currentMedia, url: e.target.value})}
              />
            </FormGroup>
            <FormGroup>
              <Label>Alternative Text</Label>
              <Input type="text" value={currentMedia.altText || ''} onChange={e => setCurrentMedia({...currentMedia, altText: e.target.value})} disabled={currentMedia.isDecorative} />
            </FormGroup>
            <FormGroup>
              <Label htmlFor="media-caption-input">Caption</Label>
              <Input
                id="media-caption-input"
                type="text"
                maxLength={500}
                placeholder="Optional gallery caption"
                value={currentMedia.caption ?? ''}
                onChange={(e) => setCurrentMedia({ ...currentMedia, caption: e.target.value })}
                data-testid="media-caption-input"
              />
            </FormGroup>
            <FormGroup>
              <Label htmlFor="media-uploader-input">Uploader Name</Label>
              <Input
                id="media-uploader-input"
                type="text"
                maxLength={100}
                placeholder="Optional guest name"
                value={currentMedia.uploaderName ?? ''}
                onChange={(e) => setCurrentMedia({ ...currentMedia, uploaderName: e.target.value })}
                data-testid="media-uploader-input"
              />
            </FormGroup>
            <div className="md:col-span-2 flex flex-col sm:flex-row sm:items-center gap-4">
              <FormGroup className="space-y-0">
                <div className="flex items-center">
                  <Checkbox
                    checked={currentMedia.isDecorative || false}
                    onChange={e => setCurrentMedia({...currentMedia, isDecorative: e.target.checked})}
                    className="mr-2"
                  />
                  <Label className="mb-0">Decorative (no alt text)</Label>
                </div>
              </FormGroup>
              <FormGroup className="space-y-0">
                <div className="flex items-center">
                  <Checkbox
                    checked={Boolean(currentMedia.publishToGallery)}
                    onChange={e => setCurrentMedia({...currentMedia, publishToGallery: e.target.checked})}
                    className="mr-2"
                    data-testid="publish-to-gallery-checkbox"
                  />
                  <Label className="mb-0">Publish to Photo Gallery</Label>
                </div>
              </FormGroup>
            </div>
          </div>
          <div className="flex gap-4 mt-6">
            <Button
              onClick={handleSave}
              variant="primary"
              disabled={isSaving}
              busy={isSaving}
              data-testid="media-editor-save-btn"
            >
              {isSaving ? (
                <span className="inline-flex items-center gap-2">
                  <Icon name="Loader2" className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Saving...</span>
                </span>
              ) : (
                'Save'
              )}
            </Button>
            <Button
              onClick={() => {
                void handleCancelEdit();
              }}
              variant="ghost"
              disabled={isSaving}
              data-testid="media-editor-cancel-btn"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {media.length === 0 ? (
        <EmptyState
          message="No media items available in the library."
          actionLabel="Add Media"
          onAction={() => {
            void handleOpenCreateMedia();
          }}
        />
      ) : (
        <>
          <div className="flex flex-wrap justify-between items-center gap-3 mb-4 p-3 rounded-lg bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700">
            <Button
              variant="ghost"
              size="sm"
              disabled={eligiblePageMedia.length === 0}
              onClick={toggleSelectAllPage}
              data-testid="select-all-media-btn"
            >
              {allEligiblePageSelected
                ? 'Deselect Eligible Page Items'
                : 'Select Eligible Page Items'}
            </Button>
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-gray-300 font-medium">
              <span data-testid="media-export-eligibility-summary">
                {eligiblePageMedia.length} eligible {eligiblePageMedia.length === 1 ? 'item' : 'items'}
                {excludedPageCount > 0
                  ? ` · ${excludedPageCount} excluded from ZIP`
                  : ''}
              </span>
              {selectedIds.length > 0 && (
                <span>· {selectedIds.length} selected</span>
              )}
            </div>
          </div>

          <div className={`grid grid-cols-2 md:grid-cols-4 gap-4 transition-opacity ${loading ? 'opacity-65' : ''}`}>
            {pageMediaEligibility.map(
              ({ media: m, exportEligible, exportBlockReason, isPendingReview }) => (
                <MediaCard
                  key={m.id}
                  media={m}
                  exportEligible={exportEligible}
                  exportBlockReason={exportBlockReason}
                  isPendingReview={isPendingReview}
                  isSelected={exportEligible && selectedIdSet.has(m.id)}
                  onToggleSelect={toggleSelectMedia}
                  onEdit={handleEditMedia}
                  onDelete={handleDelete}
                />
              )
            )}
          </div>
        </>
      )}

      <div className="flex justify-between items-center mt-8 pt-4 border-t border-gray-200 dark:border-gray-700" data-testid="media-pagination-controls">
        <Button
          ref={prevPageButtonRef}
          variant="secondary"
          disabled={page <= 1 && !loading}
          aria-disabled={loading || undefined}
          onClick={() => {
            if (loading || page <= 1) return;
            const targetPage = Math.max(1, page - 1);
            if (targetPage <= 1 && document.activeElement === prevPageButtonRef.current) {
              pendingBoundaryHandoffRef.current = {
                direction: 'next',
                targetPage,
                hasStartedLoading: false,
              };
            }
            setPage(targetPage);
          }}
          aria-label="Previous page"
        >
          Previous
        </Button>
        <span className="text-sm text-gray-600 dark:text-gray-300">
          Page {page} of {totalPages || 1} ({total} items)
        </span>
        <Button
          ref={nextPageButtonRef}
          variant="secondary"
          disabled={(page >= totalPages || totalPages === 0) && !loading}
          aria-disabled={loading || undefined}
          onClick={() => {
            if (loading || page >= totalPages || totalPages === 0) return;
            const targetPage = Math.min(totalPages, page + 1);
            if (targetPage >= totalPages && document.activeElement === nextPageButtonRef.current) {
              pendingBoundaryHandoffRef.current = {
                direction: 'prev',
                targetPage,
                hasStartedLoading: false,
              };
            }
            setPage(targetPage);
          }}
          aria-label="Next page"
        >
          Next
        </Button>
      </div>

      <Dialog
        isOpen={offPageRejectDialogIds !== null}
        onClose={() => setOffPageRejectDialogIds(null)}
        role="alertdialog"
        title="Confirm Cross-Page Photo Rejection"
        description="Your selection includes pending photos from other pages. Rejecting permanently deletes all selected uploads and cannot be undone."
        showCloseButton
      >
        {offPageRejectDialogIds && (() => {
          const dialogOnPage = offPageRejectDialogIds.filter((id) => visiblePendingIdSet.has(id));
          const dialogOffPage = offPageRejectDialogIds.filter((id) => !visiblePendingIdSet.has(id));
          return (
            <div className="space-y-4" data-testid="off-page-reject-dialog">
              <p className="text-sm text-stone-700 dark:text-stone-200">
                You are about to permanently delete{' '}
                <strong>{offPageRejectDialogIds.length}</strong> pending photo(s):{' '}
                <strong>{dialogOnPage.length}</strong> on Page {pendingPage} and{' '}
                <strong>{dialogOffPage.length}</strong> off-page.
              </p>
              <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/40 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-amber-900 dark:text-amber-200 mb-2">
                  Off-Page Photos Included ({dialogOffPage.length})
                </p>
                <ul
                  className="space-y-1.5 max-h-48 overflow-y-auto text-xs text-stone-800 dark:text-stone-100"
                  data-testid="off-page-reject-items-list"
                >
                  {dialogOffPage.map((id) => {
                    const meta = selectedPendingMeta[id];
                    return (
                      <li
                        key={id}
                        className="flex items-center justify-between gap-2 py-1 border-b border-amber-200/60 dark:border-amber-900/60 last:border-b-0"
                      >
                        <span className="font-medium truncate">
                          {meta?.title || `Pending Photo (${id})`}
                          {meta?.uploaderName ? ` · ${meta.uploaderName}` : ''}
                        </span>
                        <span className="shrink-0 text-[11px] text-stone-600 dark:text-stone-300">
                          {meta?.page ? `Page ${meta.page}` : 'Off-page'}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setOffPageRejectDialogIds(null)}
                  data-testid="cancel-off-page-reject-btn"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    handleClearOffPagePending();
                    setOffPageRejectDialogIds(null);
                  }}
                  data-testid="dialog-clear-off-page-btn"
                >
                  Clear Off-Page
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={isBatchModerating}
                  busy={isBatchModerating}
                  onClick={() => {
                    if (isBatchModeratingRef.current) return;
                    const targetIds = offPageRejectDialogIds;
                    setOffPageRejectDialogIds(null);
                    void executeBatchReject(targetIds);
                  }}
                  data-testid="confirm-off-page-reject-btn"
                >
                  Reject Selected ({offPageRejectDialogIds.length})
                </Button>
              </div>
            </div>
          );
        })()}
      </Dialog>

      <PhotoUploadQRModal
        isOpen={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        uploadUrl={qrUploadUrl}
        activeUploadUrl={qrActiveUploadUrl}
        configuredUploadUrl={qrConfiguredUploadUrl}
        tokenVersion={qrTokenVersion}
        isRotating={isRotatingQrToken}
        onRotateToken={onRotateQrToken}
        qrStatus={qrStatus}
        qrErrorMessage={qrError}
        onRetryLoadQr={onEnsureQrLoaded}
      />
    </div>
  );
}

interface PhotoQrSettingsSnapshot {
  uploadUrl: string;
  activeUploadUrl?: string;
  configuredUploadUrl?: string;
  tokenVersion: number;
  autoApproveGuestPhotos: boolean;
}

async function requestPhotoQrSettings(): Promise<PhotoQrSettingsSnapshot | null> {
  const res = await apiClient.get<unknown>('/api/admin/photos/qr');
  if (!res || typeof res !== 'object' || Array.isArray(res)) {
    return null;
  }
  const envelope = res as {
    uploadUrl?: unknown;
    activeUploadUrl?: unknown;
    configuredUploadUrl?: unknown;
    tokenVersion?: unknown;
    autoApproveGuestPhotos?: unknown;
    data?: {
      uploadUrl?: unknown;
      activeUploadUrl?: unknown;
      configuredUploadUrl?: unknown;
      tokenVersion?: unknown;
      autoApproveGuestPhotos?: unknown;
    };
  };
  const payload =
    envelope.data && typeof envelope.data === 'object' && !Array.isArray(envelope.data)
      ? envelope.data
      : envelope;
  const hasQrPayloadField =
    'uploadUrl' in payload ||
    'activeUploadUrl' in payload ||
    'configuredUploadUrl' in payload ||
    'tokenVersion' in payload ||
    'autoApproveGuestPhotos' in payload;
  if (!hasQrPayloadField) {
    return null;
  }
  return {
    uploadUrl: typeof payload.uploadUrl === 'string' ? payload.uploadUrl : '',
    ...(typeof payload.activeUploadUrl === 'string'
      ? { activeUploadUrl: payload.activeUploadUrl }
      : {}),
    ...(typeof payload.configuredUploadUrl === 'string'
      ? { configuredUploadUrl: payload.configuredUploadUrl }
      : {}),
    tokenVersion:
      typeof payload.tokenVersion === 'number' && payload.tokenVersion >= 1
        ? payload.tokenVersion
        : 1,
    autoApproveGuestPhotos: Boolean(payload.autoApproveGuestPhotos),
  };
}

interface MediaPageSnapshot {
  media: MediaDTO[];
  total: number;
  totalPages: number;
  resolvedPage?: number;
}

interface MediaSnapshotSetters {
  currentPage: number;
  setMedia: React.Dispatch<React.SetStateAction<MediaDTO[]>>;
  setTotal: React.Dispatch<React.SetStateAction<number>>;
  setTotalPages: React.Dispatch<React.SetStateAction<number>>;
  setPage: React.Dispatch<React.SetStateAction<number>>;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
}

async function requestPendingPhotos(
  targetPage: number = 1,
  targetLimit: number = 50
): Promise<PendingModerationSnapshot | null> {
  const endpoint =
    targetPage === 1 && targetLimit === 50
      ? '/api/admin/photos/moderation'
      : `/api/admin/photos/moderation?page=${targetPage}&limit=${targetLimit}`;
  const res = await apiClient.get<unknown>(endpoint);
  const attachedMeta =
    typeof getResponsePaginationMeta === 'function' ? getResponsePaginationMeta(res) : undefined;

  if (typeof res === 'object' && res !== null && !Array.isArray(res)) {
    const envelope = res as {
      photos?: unknown;
      data?: unknown;
      pendingCount?: unknown;
      total?: unknown;
      counts?: { PENDING?: unknown };
      pagination?: {
        page?: unknown;
        limit?: unknown;
        total?: unknown;
        totalPages?: unknown;
      };
    };
    const photos = Array.isArray(envelope.photos)
      ? (envelope.photos as PendingPhoto[])
      : Array.isArray(envelope.data)
        ? (envelope.data as PendingPhoto[])
        : null;
    if (!photos) {
      return null;
    }

    const totalFromEnvelope =
      typeof envelope.pendingCount === 'number'
        ? envelope.pendingCount
        : typeof envelope.pagination?.total === 'number'
          ? envelope.pagination.total
          : typeof envelope.total === 'number'
            ? envelope.total
            : typeof envelope.counts?.PENDING === 'number'
              ? envelope.counts.PENDING
              : attachedMeta?.totalCount;

    const pendingCount =
      typeof totalFromEnvelope === 'number' ? totalFromEnvelope : photos.length;
    const resolvedPage =
      typeof envelope.pagination?.page === 'number'
        ? envelope.pagination.page
        : attachedMeta?.page ?? targetPage;
    const resolvedLimit =
      typeof envelope.pagination?.limit === 'number'
        ? envelope.pagination.limit
        : attachedMeta?.limit ?? targetLimit;
    const resolvedTotalPages =
      typeof envelope.pagination?.totalPages === 'number'
        ? envelope.pagination.totalPages
        : attachedMeta?.totalPages ??
          (pendingCount > 0 ? Math.ceil(pendingCount / Math.max(1, resolvedLimit)) : 0);

    return {
      photos,
      pendingCount,
      page: resolvedPage,
      limit: resolvedLimit,
      totalPages: resolvedTotalPages,
    };
  }

  if (Array.isArray(res)) {
    const photos = res as PendingPhoto[];
    const pendingCount = attachedMeta?.totalCount ?? photos.length;
    const resolvedPage = attachedMeta?.page ?? targetPage;
    const resolvedLimit = attachedMeta?.limit ?? targetLimit;
    const resolvedTotalPages =
      attachedMeta?.totalPages ??
      (pendingCount > 0 ? Math.ceil(pendingCount / Math.max(1, resolvedLimit)) : 0);
    return {
      photos,
      pendingCount,
      page: resolvedPage,
      limit: resolvedLimit,
      totalPages: resolvedTotalPages,
    };
  }
  return null;
}

async function requestMediaSnapshot(
  targetPage: number,
  limit: number
): Promise<MediaPageSnapshot | null> {
  const res = await apiClient.get<unknown>(`/api/media?page=${targetPage}&limit=${limit}`);
  if (
    typeof res === 'object' &&
    res !== null &&
    'data' in res &&
    Array.isArray((res as { data: unknown }).data)
  ) {
    const envelope = res as {
      data: MediaDTO[];
      total?: number;
      totalPages?: number;
      page?: number;
    };
    return {
      media: envelope.data,
      total: envelope.total ?? 0,
      totalPages: envelope.totalPages ?? 1,
      resolvedPage: envelope.page ?? targetPage,
    };
  }
  if (Array.isArray(res)) {
    return {
      media: res as MediaDTO[],
      total: res.length,
      totalPages: 1,
    };
  }
  return null;
}

function applyMediaSnapshot(
  snapshot: MediaPageSnapshot | null,
  setters: MediaSnapshotSetters
): void {
  if (snapshot) {
    setters.setMedia(snapshot.media);
    setters.setTotal(snapshot.total);
    setters.setTotalPages(snapshot.totalPages);
    if (snapshot.resolvedPage !== undefined && snapshot.resolvedPage !== setters.currentPage) {
      setters.setPage(snapshot.resolvedPage);
    }
  }
  setters.setError(null);
}

function formatMediaError(err: unknown): string {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Failed to load media library.';
  return message || 'Failed to load media library.';
}

function MediaDashboardPageInner() {
  const { addToast } = useToast();
  const [media, setMedia] = useState<MediaDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const hasLoadedRef = useRef(false);
  const lastLoadedPageRef = useRef(1);
  const skipNextPageFetchRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingPhotos, setPendingPhotos] = useState<PendingPhoto[]>([]);
  const [pendingPage, setPendingPage] = useState(1);
  const [pendingLimit, setPendingLimit] = useState(50);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [pendingTotalPages, setPendingTotalPages] = useState(1);
  const [pendingStatus, setPendingStatus] = useState<PhotoQrLoadStatus>('idle');
  const [pendingError, setPendingError] = useState<string | null>(null);
  const lastRequestedPendingPageRef = useRef<number>(1);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [a11yNotice, setA11yNotice] = useState<string>('');
  const [assertiveA11yNotice, setAssertiveA11yNotice] = useState<string>('');

  const [page, setPage] = useState(1);
  const [limit] = useState(20);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [qrUploadUrl, setQrUploadUrl] = useState('');
  const [qrActiveUploadUrl, setQrActiveUploadUrl] = useState<string | undefined>(undefined);
  const [qrConfiguredUploadUrl, setQrConfiguredUploadUrl] = useState<string | undefined>(
    undefined
  );
  const [qrTokenVersion, setQrTokenVersion] = useState(1);
  const [qrStatus, setQrStatus] = useState<PhotoQrLoadStatus>('idle');
  const [qrError, setQrError] = useState<string | null>(null);
  const [autoApproveGuestPhotos, setAutoApproveGuestPhotos] = useState(false);
  const [isUpdatingAutoApprove, setIsUpdatingAutoApprove] = useState(false);
  const [isRotatingQrToken, setIsRotatingQrToken] = useState(false);

  const announceAssertiveError = useCallback((message: string) => {
    setAssertiveA11yNotice((prev) => (prev === message ? `${message} ` : message));
  }, []);

  const applyPhotoQrSnapshot = useCallback((snapshot: PhotoQrSettingsSnapshot | null): boolean => {
    if (!snapshot) {
      setQrStatus('ready');
      setQrError(null);
      return true;
    }
    setQrTokenVersion(snapshot.tokenVersion);
    setAutoApproveGuestPhotos(snapshot.autoApproveGuestPhotos);
    const resolved = resolveDualOriginQrUrls({
      uploadUrl: snapshot.uploadUrl,
      configuredUploadUrl: snapshot.configuredUploadUrl,
      activeUploadUrl: snapshot.activeUploadUrl,
    });
    if (!resolved.hasSignedToken) {
      setQrUploadUrl('');
      setQrActiveUploadUrl(undefined);
      setQrConfiguredUploadUrl(undefined);
      setQrStatus('error');
      setQrError(QR_UNAVAILABLE_MESSAGE);
      return false;
    }
    setQrUploadUrl(snapshot.uploadUrl);
    setQrActiveUploadUrl(snapshot.activeUploadUrl);
    setQrConfiguredUploadUrl(snapshot.configuredUploadUrl);
    setQrStatus('ready');
    setQrError(null);
    return true;
  }, []);

  const ensureQrLoaded = useCallback(async () => {
    if (qrStatus !== 'ready' || !qrUploadUrl) {
      setQrStatus('loading');
      setQrError(null);
    }
    try {
      const snapshot = await requestPhotoQrSettings();
      const isValid = applyPhotoQrSnapshot(snapshot);
      if (snapshot !== null && !isValid) {
        addToast(QR_LOAD_TOAST_MESSAGE, 'error');
        announceAssertiveError(QR_LOAD_TOAST_MESSAGE);
      }
    } catch (e: unknown) {
      console.error('Failed to load photo QR settings:', e);
      setQrUploadUrl('');
      setQrActiveUploadUrl(undefined);
      setQrConfiguredUploadUrl(undefined);
      setQrStatus('error');
      setQrError(QR_UNAVAILABLE_MESSAGE);
      addToast(QR_LOAD_TOAST_MESSAGE, 'error');
      announceAssertiveError(QR_LOAD_TOAST_MESSAGE);
    }
  }, [addToast, announceAssertiveError, applyPhotoQrSnapshot, qrStatus, qrUploadUrl]);

  const handleToggleAutoApprove = useCallback(async () => {
    const nextValue = !autoApproveGuestPhotos;
    setIsUpdatingAutoApprove(true);
    try {
      const res = await apiClient.post<unknown>('/api/admin/photos/qr', {
        autoApproveGuestPhotos: nextValue,
      });
      if (res && typeof res === 'object') {
        const envelope = res as {
          uploadUrl?: unknown;
          activeUploadUrl?: unknown;
          configuredUploadUrl?: unknown;
          tokenVersion?: unknown;
          autoApproveGuestPhotos?: unknown;
        };
        const nextUploadUrl = typeof envelope.uploadUrl === 'string' ? envelope.uploadUrl : undefined;
        const nextActiveUrl =
          typeof envelope.activeUploadUrl === 'string' ? envelope.activeUploadUrl : undefined;
        const nextConfiguredUrl =
          typeof envelope.configuredUploadUrl === 'string'
            ? envelope.configuredUploadUrl
            : undefined;
        if (nextUploadUrl !== undefined || nextActiveUrl !== undefined || nextConfiguredUrl !== undefined) {
          const resolved = resolveDualOriginQrUrls({
            uploadUrl: nextUploadUrl,
            activeUploadUrl: nextActiveUrl,
            configuredUploadUrl: nextConfiguredUrl,
          });
          if (resolved.hasSignedToken) {
            if (nextUploadUrl !== undefined) setQrUploadUrl(nextUploadUrl);
            if (nextActiveUrl !== undefined) setQrActiveUploadUrl(nextActiveUrl);
            if (nextConfiguredUrl !== undefined) setQrConfiguredUploadUrl(nextConfiguredUrl);
            setQrStatus('ready');
            setQrError(null);
          }
        }
        if (typeof envelope.tokenVersion === 'number' && envelope.tokenVersion >= 1) {
          setQrTokenVersion(envelope.tokenVersion);
        }
        setAutoApproveGuestPhotos(
          typeof envelope.autoApproveGuestPhotos === 'boolean'
            ? envelope.autoApproveGuestPhotos
            : nextValue
        );
      } else {
        setAutoApproveGuestPhotos(nextValue);
      }
      setA11yNotice(
        nextValue
          ? 'Auto-approval enabled. New guest uploads will publish live immediately.'
          : 'Auto-approval disabled. New guest uploads will enter the moderation queue.'
      );
    } catch (e: unknown) {
      console.error('Failed to update auto-approve guest photos setting:', e);
      addToast(AUTO_APPROVE_ERROR_MESSAGE, 'error');
      announceAssertiveError(AUTO_APPROVE_ERROR_MESSAGE);
    } finally {
      setIsUpdatingAutoApprove(false);
    }
  }, [addToast, announceAssertiveError, autoApproveGuestPhotos]);

  const handleRotateQrToken = useCallback(async () => {
    setIsRotatingQrToken(true);
    try {
      const res = await apiClient.post<unknown>('/api/admin/photos/qr', {
        action: 'rotate',
      });
      if (res && typeof res === 'object') {
        const envelope = res as {
          uploadUrl?: unknown;
          activeUploadUrl?: unknown;
          configuredUploadUrl?: unknown;
          tokenVersion?: unknown;
        };
        const nextUploadUrl = typeof envelope.uploadUrl === 'string' ? envelope.uploadUrl : undefined;
        const nextActiveUrl =
          typeof envelope.activeUploadUrl === 'string' ? envelope.activeUploadUrl : undefined;
        const nextConfiguredUrl =
          typeof envelope.configuredUploadUrl === 'string'
            ? envelope.configuredUploadUrl
            : undefined;
        if (nextUploadUrl !== undefined || nextActiveUrl !== undefined || nextConfiguredUrl !== undefined) {
          const resolved = resolveDualOriginQrUrls({
            uploadUrl: nextUploadUrl,
            activeUploadUrl: nextActiveUrl,
            configuredUploadUrl: nextConfiguredUrl,
          });
          if (resolved.hasSignedToken) {
            if (nextUploadUrl !== undefined) setQrUploadUrl(nextUploadUrl);
            if (nextActiveUrl !== undefined) setQrActiveUploadUrl(nextActiveUrl);
            if (nextConfiguredUrl !== undefined) setQrConfiguredUploadUrl(nextConfiguredUrl);
            setQrStatus('ready');
            setQrError(null);
          }
        }
        if (typeof envelope.tokenVersion === 'number' && envelope.tokenVersion >= 1) {
          setQrTokenVersion(envelope.tokenVersion);
        }
      }
      setA11yNotice('Guest photo QR link rotated. Previous QR links are now invalid.');
    } catch (e: unknown) {
      console.error('Failed to rotate guest photo QR token:', e);
      addToast(QR_ROTATE_ERROR_MESSAGE, 'error');
      announceAssertiveError(QR_ROTATE_ERROR_MESSAGE);
    } finally {
      setIsRotatingQrToken(false);
    }
  }, [addToast, announceAssertiveError]);

  const applyPendingSnapshot = useCallback((snapshot: PendingModerationSnapshot | null) => {
    if (!snapshot) return;
    setPendingPhotos(snapshot.photos);
    setPendingTotal(snapshot.pendingCount);
    setPendingPage(snapshot.page);
    setPendingLimit(snapshot.limit);
    setPendingTotalPages(snapshot.totalPages);
  }, []);

  const fetchPendingPhotos = useCallback(
    async (targetPendingPage = pendingPage) => {
      lastRequestedPendingPageRef.current = targetPendingPage;
      setPendingStatus('loading');
      setPendingError(null);
      try {
        const snapshot = await requestPendingPhotos(targetPendingPage, pendingLimit);
        applyPendingSnapshot(snapshot);
        setPendingStatus('ready');
        setPendingError(null);
      } catch (e: unknown) {
        console.error('Failed to load pending photos:', e);
        setPendingStatus('error');
        setPendingError(MODERATION_LOAD_ERROR_MESSAGE);
        addToast(MODERATION_LOAD_TOAST_MESSAGE, 'error');
        announceAssertiveError(MODERATION_LOAD_TOAST_MESSAGE);
      }
    },
    [pendingPage, pendingLimit, applyPendingSnapshot, addToast, announceAssertiveError]
  );

  const handleRetryPendingPhotos = useCallback(async () => {
    await fetchPendingPhotos(lastRequestedPendingPageRef.current);
  }, [fetchPendingPhotos]);

  const fetchMedia = useCallback(
    async (targetPage = page, options?: { background?: boolean }) => {
      if (!options?.background) {
        setLoading(true);
        if (!hasLoadedRef.current) {
          setError(null);
        }
      }
      try {
        const snapshot = await requestMediaSnapshot(targetPage, limit);
        applyMediaSnapshot(snapshot, {
          currentPage: page,
          setMedia,
          setTotal,
          setTotalPages,
          setPage,
          setError,
        });
        hasLoadedRef.current = true;
        setHasLoaded(true);
        lastLoadedPageRef.current = snapshot?.resolvedPage ?? targetPage;
      } catch (e: unknown) {
        console.error(e);
        const formattedError = formatMediaError(e);
        if (hasLoadedRef.current) {
          const refreshErrorMessage = `Failed to refresh media library: ${formattedError}`;
          addToast(refreshErrorMessage, 'error');
          announceAssertiveError(refreshErrorMessage);
        } else {
          setError(formattedError);
        }
      } finally {
        if (!options?.background) {
          setLoading(false);
        }
      }
    },
    [page, limit, addToast, announceAssertiveError]
  );

  const handleSetPage: React.Dispatch<React.SetStateAction<number>> = useCallback((nextPage) => {
    setLoading(true);
    if (!hasLoadedRef.current) {
      setError(null);
    }
    setPage(nextPage);
  }, []);

  useEffect(() => {
    if (skipNextPageFetchRef.current) {
      skipNextPageFetchRef.current = false;
      return;
    }

    let cancelled = false;

    void requestMediaSnapshot(page, limit)
      .then((snapshot) => {
        if (cancelled) return;
        applyMediaSnapshot(snapshot, {
          currentPage: page, setMedia, setTotal, setTotalPages, setPage, setError,
        });
        hasLoadedRef.current = true;
        setHasLoaded(true);
        lastLoadedPageRef.current = snapshot?.resolvedPage ?? page;
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        console.error(e);
        const formattedError = formatMediaError(e);
        if (hasLoadedRef.current) {
          const refreshErrorMessage = `Failed to load media page: ${formattedError}`;
          addToast(refreshErrorMessage, 'error');
          announceAssertiveError(refreshErrorMessage);
          if (page !== lastLoadedPageRef.current) {
            skipNextPageFetchRef.current = true;
            setPage(lastLoadedPageRef.current);
          }
        } else {
          setError(formattedError);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [page, limit, addToast, announceAssertiveError]);

  useEffect(() => {
    let cancelled = false;

    const pendingTask = requestPendingPhotos()
      .then((snapshot) => {
        if (cancelled) return;
        if (snapshot !== null) {
          applyPendingSnapshot(snapshot);
        }
        setPendingStatus('ready');
        setPendingError(null);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        console.error('Failed to load pending photos:', e);
        setPendingStatus('error');
        setPendingError(MODERATION_LOAD_ERROR_MESSAGE);
        addToast(MODERATION_LOAD_TOAST_MESSAGE, 'error');
        announceAssertiveError(MODERATION_LOAD_TOAST_MESSAGE);
      });

    const qrTask = requestPhotoQrSettings()
      .then((qrSnapshot) => {
        if (cancelled) return;
        const isValid = applyPhotoQrSnapshot(qrSnapshot);
        if (qrSnapshot !== null && !isValid) {
          addToast(QR_LOAD_TOAST_MESSAGE, 'error');
          announceAssertiveError(QR_LOAD_TOAST_MESSAGE);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        console.error('Failed to load photo QR settings:', e);
        setQrUploadUrl('');
        setQrActiveUploadUrl(undefined);
        setQrConfiguredUploadUrl(undefined);
        setQrStatus('error');
        setQrError(QR_UNAVAILABLE_MESSAGE);
        addToast(QR_LOAD_TOAST_MESSAGE, 'error');
        announceAssertiveError(QR_LOAD_TOAST_MESSAGE);
      });

    void Promise.all([pendingTask, qrTask]);

    return () => {
      cancelled = true;
    };
  }, [addToast, announceAssertiveError, applyPendingSnapshot, applyPhotoQrSnapshot]);

  const handleRetry = async () => {
    await Promise.all([fetchMedia(page), fetchPendingPhotos(pendingPage)]);
  };

  return (
    <AdminViewState
      isLoading={loading && !hasLoaded}
      isRefreshing={loading && hasLoaded}
      refreshingMessage="Loading media page..."
      error={error}
      onRetry={handleRetry}
      loadingMessage="Loading media library..."
    >
      <MediaDashboardContent
        media={media}
        loading={loading}
        page={page}
        totalPages={totalPages}
        total={total}
        setPage={handleSetPage}
        pendingPhotos={pendingPhotos}
        setPendingPhotos={setPendingPhotos}
        pendingPage={pendingPage}
        pendingLimit={pendingLimit}
        pendingTotal={pendingTotal}
        pendingTotalPages={pendingTotalPages}
        setPendingTotal={setPendingTotal}
        pendingStatus={pendingStatus}
        pendingError={pendingError}
        fetchPendingPhotos={fetchPendingPhotos}
        onRetryPendingPhotos={handleRetryPendingPhotos}
        drawerOpen={drawerOpen}
        setDrawerOpen={setDrawerOpen}
        a11yNotice={a11yNotice}
        setA11yNotice={setA11yNotice}
        assertiveA11yNotice={assertiveA11yNotice}
        fetchMedia={fetchMedia}
        qrUploadUrl={qrUploadUrl}
        qrActiveUploadUrl={qrActiveUploadUrl}
        qrConfiguredUploadUrl={qrConfiguredUploadUrl}
        qrTokenVersion={qrTokenVersion}
        qrStatus={qrStatus}
        qrError={qrError}
        autoApproveGuestPhotos={autoApproveGuestPhotos}
        onToggleAutoApprove={handleToggleAutoApprove}
        isUpdatingAutoApprove={isUpdatingAutoApprove}
        onRotateQrToken={handleRotateQrToken}
        isRotatingQrToken={isRotatingQrToken}
        onEnsureQrLoaded={ensureQrLoaded}
      />
    </AdminViewState>
  );
}

export default function MediaDashboardPage() {
  const ToastBoundary =
    typeof EnsureToastProvider === 'function' ? EnsureToastProvider : Fragment;

  return (
    <ToastBoundary>
      <MediaDashboardPageInner />
    </ToastBoundary>
  );
}
