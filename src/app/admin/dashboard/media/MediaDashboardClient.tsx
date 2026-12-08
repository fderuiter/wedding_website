'use client';
import { Fragment, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import { AdminViewState } from '@/components/admin/AdminViewState';
import { PhotoUploadQRModal } from '@/components/admin/PhotoUploadQRModal';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { StatusBadge } from '@/components/ui/StatusBadge';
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

interface PendingSelectionMeta {
  page: number;
  title: string;
  uploaderName?: string;
}

function getPendingPhotoTitle(
  photo: PendingPhoto,
  draft?: { caption: string; uploaderName: string },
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
  pendingPhotos: PendingPhoto[]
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
    (m.moderationStatus === 'PENDING' ||
      pendingPhotos.some((p) => p.mediaId === m.id || p.data?.mediaId === m.id))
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
  fetchPendingPhotos: (_targetPage?: number) => Promise<void>;
  drawerOpen: boolean;
  setDrawerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  a11yNotice: string;
  setA11yNotice: React.Dispatch<React.SetStateAction<string>>;
  fetchMedia: (_targetPage?: number, _options?: { background?: boolean }) => Promise<void>;
  qrUploadUrl: string;
  qrActiveUploadUrl?: string;
  qrConfiguredUploadUrl?: string;
  qrTokenVersion: number;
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
  fetchPendingPhotos,
  drawerOpen,
  setDrawerOpen,
  a11yNotice,
  setA11yNotice,
  fetchMedia,
  qrUploadUrl,
  qrActiveUploadUrl,
  qrConfiguredUploadUrl,
  qrTokenVersion,
  autoApproveGuestPhotos,
  onToggleAutoApprove,
  isUpdatingAutoApprove,
  onRotateQrToken,
  isRotatingQrToken,
  onEnsureQrLoaded,
}: MediaDashboardContentProps) {
  const [currentMedia, setCurrentMedia] = useState<Partial<MediaDTO>>({});
  const [isEditing, setIsEditing] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedPendingIds, setSelectedPendingIds] = useState<string[]>([]);
  const [selectedPendingMeta, setSelectedPendingMeta] = useState<
    Record<string, PendingSelectionMeta>
  >({});
  const [offPageRejectDialogIds, setOffPageRejectDialogIds] = useState<string[] | null>(null);
  const [pendingEdits, setPendingEdits] = useState<
    Record<string, { caption: string; uploaderName: string }>
  >({});
  const [pendingItemErrors, setPendingItemErrors] = useState<Record<string, string>>({});
  const [isExporting, setIsExporting] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const { confirm, addToast } = useToast();
  const { requestFocusHandoff } = useFocusHandoff();
  const moderationDrawerTriggerRef = useRef<HTMLButtonElement>(null);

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

  const announcePoliteStatus = (message: string) => {
    setA11yNotice((prev) => (prev === message ? `${message} ` : message));
  };

  const clearPendingItemError = (id: string) => {
    setPendingItemErrors((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const reconcilePendingAfterRemoval = async (removedIds: string[]) => {
    if (removedIds.length === 0) return;
    const removedSet = new Set(removedIds);
    const removedVisibleCount = pendingPhotos.filter((p) => removedSet.has(p.id)).length;
    if (removedVisibleCount === 0) return;

    const remainingOnPage = pendingPhotos.length - removedVisibleCount;
    const nextTotal = Math.max(0, effectivePendingTotal - removedVisibleCount);
    const hadOffPageItems =
      effectivePendingTotal > pendingPhotos.length || pendingTotalPages > 1 || pendingPage > 1;

    setPendingPhotos((prev) => prev.filter((p) => !removedSet.has(p.id)));
    setPendingTotal(nextTotal);

    if (hadOffPageItems && nextTotal > 0) {
      const targetModerationPage =
        remainingOnPage === 0 && pendingPage > 1 ? pendingPage - 1 : pendingPage;
      await fetchPendingPhotos(targetModerationPage);
    }
  };

  const handleOpenQrModal = () => {
    setQrModalOpen(true);
    void onEnsureQrLoaded();
  };

  const getPendingDraft = (photo: PendingPhoto) => {
    const existing = pendingEdits[photo.id];
    if (existing) {
      return existing;
    }
    const photoData = photo.data || {};
    return {
      caption: String(photo.caption ?? photoData.caption ?? ''),
      uploaderName: String(photo.uploaderName ?? photoData.uploaderName ?? ''),
    };
  };

  const updatePendingDraft = (
    photo: PendingPhoto,
    patch: Partial<{ caption: string; uploaderName: string }>
  ) => {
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
  };

  const handleApprove = async (id: string) => {
    try {
      const draftOverride = pendingEdits[id];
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
    }
  };

  const handleReject = async (id: string) => {
    const confirmed = await confirm(
      'Reject this photo? Rejecting permanently deletes the uploaded photo and cannot be undone.'
    );
    if (!confirmed) return;
    try {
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
    }
  };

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
    }
  };

  const executeBatchReject = async (idsToReject: string[]) => {
    if (idsToReject.length === 0) return;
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
    }
  };

  const handleBatchReject = async (idsToReject: string[] = selectedPendingIds) => {
    if (idsToReject.length === 0) return;
    const hasOffPageItems = idsToReject.some((id) => !visiblePendingIdSet.has(id));
    if (hasOffPageItems) {
      setOffPageRejectDialogIds(idsToReject);
      return;
    }
    const confirmed = await confirm(
      `Reject ${idsToReject.length} selected photo(s)? Rejecting permanently deletes the uploaded photos and cannot be undone.`
    );
    if (!confirmed) return;
    await executeBatchReject(idsToReject);
  };

  const toggleSelectPendingPhoto = (id: string) => {
    const target = pendingPhotos.find((p) => p.id === id);
    if (target) {
      recordPendingPhotosMeta([target]);
    }
    setSelectedPendingIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  const toggleSelectAllPendingPhotos = () => {
    if (pendingPhotos.length === 0) return;
    const allPageSelected = pendingPhotos.every((p) => selectedPendingIds.includes(p.id));
    if (allPageSelected) {
      setSelectedPendingIds((prev) => prev.filter((id) => !visiblePendingIdSet.has(id)));
    } else {
      recordPendingPhotosMeta(pendingPhotos);
      const pageIds = pendingPhotos.map((p) => p.id);
      setSelectedPendingIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    }
  };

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
          setSelectedPendingIds((prev) =>
            prev.filter((pid) => !approvedPendingIds.includes(pid))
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
    }
  };

  const handleDelete = async (id: string) => {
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
  };

  const pageMediaEligibility = useMemo(
    () =>
      media.map((m) => ({
        media: m,
        ...resolveMediaExportEligibility(m, pendingPhotos),
      })),
    [media, pendingPhotos]
  );

  const eligiblePageMedia = useMemo(
    () => pageMediaEligibility.filter((entry) => entry.exportEligible).map((entry) => entry.media),
    [pageMediaEligibility]
  );

  const excludedPageCount = pageMediaEligibility.length - eligiblePageMedia.length;

  const toggleSelectMedia = (id: string) => {
    const entry = pageMediaEligibility.find((item) => item.media.id === id);
    if (entry && !entry.exportEligible) {
      return;
    }
    setSelectedIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAllPage = () => {
    if (eligiblePageMedia.length === 0) return;
    const eligiblePageIds = new Set(eligiblePageMedia.map((m) => m.id));
    const allEligiblePageSelected = eligiblePageMedia.every((m) => selectedIds.includes(m.id));
    if (allEligiblePageSelected) {
      setSelectedIds((prev) => prev.filter((id) => !eligiblePageIds.has(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...eligiblePageMedia.map((m) => m.id)])));
    }
  };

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
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
        data-testid="moderation-announcer"
      >
        {a11yNotice}
      </div>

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
            <button
              type="button"
              role="switch"
              aria-checked={autoApproveGuestPhotos}
              aria-labelledby="auto-approve-guest-photos-label"
              disabled={isUpdatingAutoApprove}
              onClick={() => {
                void onToggleAutoApprove();
              }}
              data-testid="auto-approve-guest-photos-toggle"
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-50 ${
                autoApproveGuestPhotos ? 'bg-emerald-600' : 'bg-stone-300 dark:bg-stone-600'
              }`}
            >
              <span
                aria-hidden="true"
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                  autoApproveGuestPhotos ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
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
            {effectivePendingTotal > 0 && (
              <span
                data-testid="pending-count-badge"
                className="ml-1 px-2 py-0.5 text-xs font-bold rounded-full bg-amber-500 text-stone-900"
              >
                {effectivePendingTotal}
              </span>
            )}
          </Button>

          <Button onClick={() => { setCurrentMedia({ url: '', altText: '', isDecorative: false }); setIsEditing(true); }}>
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
              <span className="text-xs font-semibold px-3 py-1 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-800" data-testid="pending-photo-counter">
                {effectivePendingTotal} Pending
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

          {pendingPhotos.length === 0 ? (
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
                  onClick={toggleSelectAllPendingPhotos}
                  data-testid="select-all-pending-btn"
                >
                  {pendingPhotos.length > 0 && pendingPhotos.every((p) => selectedPendingIds.includes(p.id))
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
                    disabled={selectedPendingIds.length === 0}
                    onClick={() => handleBatchApprove()}
                    data-testid="batch-approve-btn"
                  >
                    Approve Selected ({selectedPendingIds.length})
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={selectedPendingIds.length === 0}
                    onClick={() => handleBatchReject()}
                    data-testid="batch-reject-btn"
                  >
                    Reject Selected ({selectedPendingIds.length})
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" data-testid="pending-photos-list">
                {pendingPhotos.map((photo) => {
                  const photoData = photo.data || {};
                  const imageUrl = photo.url || photoData.url;
                  const draft = getPendingDraft(photo);
                  const uploaderName = draft.uploaderName.trim() || undefined;
                  const caption = draft.caption.trim() || undefined;
                  const hasDraftEdit = Boolean(pendingEdits[photo.id]);
                  const title =
                    caption ||
                    (!hasDraftEdit ? photo.title || photoData.title || photoData.altText : undefined) ||
                    (uploaderName ? `Photo by ${uploaderName}` : 'Guest Photo');
                  const createdDate = photo.createdAt ? new Date(photo.createdAt).toLocaleString() : 'Recently';
                  const isSelected = selectedPendingIds.includes(photo.id);
                  const itemError = pendingItemErrors[photo.id];

                  return (
                    <div
                      key={photo.id}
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
                              onChange={() => toggleSelectPendingPhoto(photo.id)}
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
                              value={draft.caption}
                              onChange={(e) =>
                                updatePendingDraft(photo, { caption: e.target.value })
                              }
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
                              value={draft.uploaderName}
                              onChange={(e) =>
                                updatePendingDraft(photo, { uploaderName: e.target.value })
                              }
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
                          data-testid={`approve-photo-${photo.id}`}
                          onClick={() => handleApprove(photo.id)}
                          className="flex-1 flex items-center justify-center gap-1 text-xs py-2"
                          aria-label={`Approve photo ${title}`}
                        >
                          <Icon name="Check" className="w-3.5 h-3.5" />
                          Approve
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          data-testid={`reject-photo-${photo.id}`}
                          onClick={() => handleReject(photo.id)}
                          className="flex-1 flex items-center justify-center gap-1 text-xs py-2"
                          aria-label={`Reject photo ${title}`}
                        >
                          <Icon name="X" className="w-3.5 h-3.5" />
                          Reject
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {(pendingTotalPages > 1 || effectivePendingTotal > pendingLimit) && (
                <footer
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
                </footer>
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
            <Button onClick={handleSave} variant="primary">Save</Button>
            <Button onClick={() => setIsEditing(false)} variant="ghost">Cancel</Button>
          </div>
        </div>
      )}

      {media.length === 0 ? (
        <EmptyState
          message="No media items available in the library."
          actionLabel="Add Media"
          onAction={() => {
            setCurrentMedia({ url: '', altText: '', isDecorative: false });
            setIsEditing(true);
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
              {eligiblePageMedia.length > 0 &&
              eligiblePageMedia.every((m) => selectedIds.includes(m.id))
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

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {pageMediaEligibility.map(({ media: m, exportEligible, exportBlockReason }) => {
              const isSelected = exportEligible && selectedIds.includes(m.id);
              const blockReasonLabel = exportEligible
                ? undefined
                : formatExportBlockReasonLabel(exportBlockReason);
              return (
                <div
                  key={m.id}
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
                      onChange={() => toggleSelectMedia(m.id)}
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
                    <MediaImage media={m} fallbackUrl="/images/placeholder.png" fallbackAlt="Unlabelled media asset" className="object-cover w-full h-full rounded" />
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
                      {!m.publishToGallery &&
                        (m.moderationStatus === 'PENDING' ||
                          pendingPhotos.some(
                            (p) => p.mediaId === m.id || p.data?.mediaId === m.id
                          )) && (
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
                  <div className="text-sm truncate mb-1" title={m.url}>{m.url}</div>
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
                      onClick={() => {
                        setCurrentMedia({
                          ...m,
                          caption: m.caption ?? '',
                          uploaderName: m.uploaderName ?? '',
                        });
                        setIsEditing(true);
                      }}
                      className="flex-1"
                    >
                      Edit
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      aria-label={m.altText ? `Delete media: ${m.altText}` : 'Delete unnamed item'}
                      onClick={() => handleDelete(m.id)}
                      className="flex-1"
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <div className="flex justify-between items-center mt-8 pt-4 border-t border-gray-200 dark:border-gray-700" data-testid="media-pagination-controls">
        <Button
          variant="secondary"
          disabled={page <= 1 || loading}
          onClick={() => setPage(p => Math.max(1, p - 1))}
          aria-label="Previous page"
        >
          Previous
        </Button>
        <span className="text-sm text-gray-600 dark:text-gray-300">
          Page {page} of {totalPages || 1} ({total} items)
        </span>
        <Button
          variant="secondary"
          disabled={page >= totalPages || totalPages === 0 || loading}
          onClick={() => setPage(p => Math.min(totalPages, p + 1))}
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
                  onClick={() => {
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
  if (!res || typeof res !== 'object') {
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
  const payload = envelope.data && typeof envelope.data === 'object' ? envelope.data : envelope;
  if (typeof payload.uploadUrl !== 'string') {
    return null;
  }
  return {
    uploadUrl: payload.uploadUrl,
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

export default function MediaDashboardPage() {
  const [media, setMedia] = useState<MediaDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingPhotos, setPendingPhotos] = useState<PendingPhoto[]>([]);
  const [pendingPage, setPendingPage] = useState(1);
  const [pendingLimit, setPendingLimit] = useState(50);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [pendingTotalPages, setPendingTotalPages] = useState(1);
  const pendingPageRef = useRef(pendingPage);
  const pendingLimitRef = useRef(pendingLimit);
  useEffect(() => {
    pendingPageRef.current = pendingPage;
    pendingLimitRef.current = pendingLimit;
  }, [pendingPage, pendingLimit]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [a11yNotice, setA11yNotice] = useState<string>('');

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
  const [autoApproveGuestPhotos, setAutoApproveGuestPhotos] = useState(false);
  const [isUpdatingAutoApprove, setIsUpdatingAutoApprove] = useState(false);
  const [isRotatingQrToken, setIsRotatingQrToken] = useState(false);

  const applyPhotoQrSnapshot = useCallback((snapshot: PhotoQrSettingsSnapshot | null) => {
    if (!snapshot) return;
    setQrUploadUrl(snapshot.uploadUrl);
    setQrActiveUploadUrl(snapshot.activeUploadUrl);
    setQrConfiguredUploadUrl(snapshot.configuredUploadUrl);
    setQrTokenVersion(snapshot.tokenVersion);
    setAutoApproveGuestPhotos(snapshot.autoApproveGuestPhotos);
  }, []);

  const ensureQrLoaded = useCallback(async () => {
    try {
      const snapshot = await requestPhotoQrSettings();
      applyPhotoQrSnapshot(snapshot);
    } catch (e: unknown) {
      console.error('Failed to load photo QR settings:', e);
    }
  }, [applyPhotoQrSnapshot]);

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
        if (typeof envelope.uploadUrl === 'string') {
          setQrUploadUrl(envelope.uploadUrl);
        }
        if (typeof envelope.activeUploadUrl === 'string') {
          setQrActiveUploadUrl(envelope.activeUploadUrl);
        }
        if (typeof envelope.configuredUploadUrl === 'string') {
          setQrConfiguredUploadUrl(envelope.configuredUploadUrl);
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
      setA11yNotice('Failed to update auto-approval setting.');
    } finally {
      setIsUpdatingAutoApprove(false);
    }
  }, [autoApproveGuestPhotos]);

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
        if (typeof envelope.uploadUrl === 'string') {
          setQrUploadUrl(envelope.uploadUrl);
        }
        if (typeof envelope.activeUploadUrl === 'string') {
          setQrActiveUploadUrl(envelope.activeUploadUrl);
        }
        if (typeof envelope.configuredUploadUrl === 'string') {
          setQrConfiguredUploadUrl(envelope.configuredUploadUrl);
        }
        if (typeof envelope.tokenVersion === 'number' && envelope.tokenVersion >= 1) {
          setQrTokenVersion(envelope.tokenVersion);
        }
      }
      setA11yNotice('Guest photo QR link rotated. Previous QR links are now invalid.');
    } catch (e: unknown) {
      console.error('Failed to rotate guest photo QR token:', e);
      setA11yNotice('Failed to rotate guest photo QR link.');
    } finally {
      setIsRotatingQrToken(false);
    }
  }, []);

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
      try {
        const snapshot = await requestPendingPhotos(targetPendingPage, pendingLimit);
        applyPendingSnapshot(snapshot);
      } catch (e: unknown) {
        console.error('Failed to load pending photos:', e);
      }
    },
    [pendingPage, pendingLimit, applyPendingSnapshot]
  );

  const fetchMedia = async (targetPage = page, options?: { background?: boolean }) => {
    if (!options?.background) {
      setLoading(true);
      setError(null);
    }
    try {
      const snapshot = await requestMediaSnapshot(targetPage, limit);
      applyMediaSnapshot(snapshot, {
        currentPage: page, setMedia, setTotal, setTotalPages, setPage, setError,
      });
    } catch (e: unknown) {
      console.error(e);
      setError(formatMediaError(e));
    } finally {
      if (!options?.background) {
        setLoading(false);
      }
    }
  };

  const handleSetPage: React.Dispatch<React.SetStateAction<number>> = useCallback((nextPage) => {
    setLoading(true);
    setError(null);
    setPage(nextPage);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const mediaTask = requestMediaSnapshot(page, limit)
      .then((snapshot) => {
        if (cancelled) return;
        applyMediaSnapshot(snapshot, {
          currentPage: page, setMedia, setTotal, setTotalPages, setPage, setError,
        });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        console.error(e);
        setError(formatMediaError(e));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    const pendingTask = requestPendingPhotos(pendingPageRef.current, pendingLimitRef.current)
      .then((snapshot) => {
        if (!cancelled && snapshot !== null) {
          applyPendingSnapshot(snapshot);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          console.error('Failed to load pending photos:', e);
        }
      });

    const qrTask = requestPhotoQrSettings()
      .then((qrSnapshot) => {
        if (!cancelled) {
          applyPhotoQrSnapshot(qrSnapshot);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          console.error('Failed to load photo QR settings:', e);
        }
      });

    void Promise.all([mediaTask, pendingTask, qrTask]);

    return () => {
      cancelled = true;
    };
  }, [page, limit, applyPhotoQrSnapshot, applyPendingSnapshot]);

  const handleRetry = async () => {
    await Promise.all([fetchMedia(page), fetchPendingPhotos(pendingPage)]);
  };

  const ToastBoundary =
    typeof EnsureToastProvider === 'function' ? EnsureToastProvider : Fragment;

  return (
    <ToastBoundary>
      <AdminViewState
        isLoading={loading}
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
          fetchPendingPhotos={fetchPendingPhotos}
          drawerOpen={drawerOpen}
          setDrawerOpen={setDrawerOpen}
          a11yNotice={a11yNotice}
          setA11yNotice={setA11yNotice}
          fetchMedia={fetchMedia}
          qrUploadUrl={qrUploadUrl}
          qrActiveUploadUrl={qrActiveUploadUrl}
          qrConfiguredUploadUrl={qrConfiguredUploadUrl}
          qrTokenVersion={qrTokenVersion}
          autoApproveGuestPhotos={autoApproveGuestPhotos}
          onToggleAutoApprove={handleToggleAutoApprove}
          isUpdatingAutoApprove={isUpdatingAutoApprove}
          onRotateQrToken={handleRotateQrToken}
          isRotatingQrToken={isRotatingQrToken}
          onEnsureQrLoaded={ensureQrLoaded}
        />
      </AdminViewState>
    </ToastBoundary>
  );
}
