'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { DEFAULT_CONFIRM_DISCARD_MESSAGE } from '@/components/ui/Dialog';
import { useToast } from '@/components/ui/ToastProvider';

function normalizeForSerialization(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map(normalizeForSerialization);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = normalizeForSerialization(entry);
      }
    }
    return sorted;
  }
  return value;
}

function stableSerialize(value: unknown): string {
  return JSON.stringify(normalizeForSerialization(value));
}

function defaultGetEntityId<TDraft>(draft: TDraft): string | undefined {
  if (draft && typeof draft === 'object' && 'id' in draft) {
    const id = (draft as { id?: unknown }).id;
    if (typeof id === 'string' && id.length > 0) {
      return id;
    }
  }
  return undefined;
}

interface UseStudioDraftLifecycleOptions<TDraft, TNormalized = TDraft> {
  initialDraft: TDraft;
  normalizeDraft?: (draft: TDraft) => TNormalized;
  getEntityId?: (draft: TDraft) => string | undefined;
  confirmDiscardMessage?: string;
  externalDirty?: boolean;
  protectBeforeUnload?: boolean;
}

interface ConfirmDiscardOverrides {
  isDirty?: boolean;
  message?: string;
}

interface UseStudioDraftLifecycleResult<TDraft> {
  isEditing: boolean;
  draft: TDraft;
  baseline: TDraft | null;
  isDirty: boolean;
  entityId: string | undefined;
  startEditing: (nextDraft: TDraft) => void;
  setDraft: Dispatch<SetStateAction<TDraft>>;
  patchDraft: (partial: Partial<TDraft>) => void;
  resetDraft: () => void;
  mergePreview: <TItem extends { id: string }, TPreviewItem extends { id: string } = TItem>(
    items: readonly TItem[],
    buildPreviewItem: (currentDraft: TDraft) => TPreviewItem,
    sort?: (a: TItem | TPreviewItem, b: TItem | TPreviewItem) => number
  ) => Array<TItem | TPreviewItem>;
  confirmDiscardAndRun: (
    action: () => void | Promise<void>,
    overrides?: ConfirmDiscardOverrides
  ) => Promise<boolean>;
}

/**
 * Shared admin studio draft lifecycle hook.
 *
 * Manages editing state, baseline snapshot, normalized dirty tracking, `isEditing`-gated
 * live preview merging, confirmation-guarded transitions (with a re-entrancy ref lock),
 * and `beforeunload` protection while unsaved changes exist.
 */
export function useStudioDraftLifecycle<TDraft, TNormalized = TDraft>({
  initialDraft,
  normalizeDraft,
  getEntityId = defaultGetEntityId,
  confirmDiscardMessage = DEFAULT_CONFIRM_DISCARD_MESSAGE,
  externalDirty = false,
  protectBeforeUnload = true,
}: UseStudioDraftLifecycleOptions<TDraft, TNormalized>): UseStudioDraftLifecycleResult<TDraft> {
  const { confirm } = useToast();
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState<TDraft>(initialDraft);
  const [baseline, setBaseline] = useState<TDraft | null>(null);
  const isConfirmingRef = useRef(false);

  const isDirty = useMemo(() => {
    if (!isEditing || baseline === null) {
      return false;
    }
    const currentNormalized = normalizeDraft ? normalizeDraft(draft) : draft;
    const baselineNormalized = normalizeDraft ? normalizeDraft(baseline) : baseline;
    return stableSerialize(currentNormalized) !== stableSerialize(baselineNormalized);
  }, [isEditing, draft, baseline, normalizeDraft]);

  const shouldProtectUnload = protectBeforeUnload && (isDirty || externalDirty);

  useEffect(() => {
    if (!shouldProtectUnload) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [shouldProtectUnload]);

  const startEditing = useCallback((nextDraft: TDraft) => {
    setDraft(nextDraft);
    setBaseline(nextDraft);
    setIsEditing(true);
  }, []);

  const patchDraft = useCallback((partial: Partial<TDraft>) => {
    setDraft((prev) => {
      if (prev && typeof prev === 'object' && !Array.isArray(prev)) {
        return { ...prev, ...partial };
      }
      return prev;
    });
  }, []);

  const resetDraft = useCallback(() => {
    setIsEditing(false);
    setDraft(initialDraft);
    setBaseline(null);
  }, [initialDraft]);

  const entityId = useMemo(
    () => (isEditing ? getEntityId(draft) : undefined),
    [isEditing, draft, getEntityId]
  );

  const mergePreview = useCallback(
    <TItem extends { id: string }, TPreviewItem extends { id: string } = TItem>(
      items: readonly TItem[],
      buildPreviewItem: (currentDraft: TDraft) => TPreviewItem,
      sort?: (a: TItem | TPreviewItem, b: TItem | TPreviewItem) => number
    ): Array<TItem | TPreviewItem> => {
      if (!isEditing) {
        return items as Array<TItem | TPreviewItem>;
      }

      const previewItem = buildPreviewItem(draft);
      const merged: Array<TItem | TPreviewItem> = items.map((item) =>
        entityId && item.id === entityId ? previewItem : item
      );

      if (!entityId) {
        merged.push(previewItem);
      }

      if (sort) {
        merged.sort(sort);
      }

      return merged;
    },
    [isEditing, draft, entityId]
  );

  const confirmDiscardAndRun = useCallback(
    (
      action: () => void | Promise<void>,
      overrides?: ConfirmDiscardOverrides
    ): Promise<boolean> => {
      const dirty = overrides?.isDirty ?? isDirty;
      if (!dirty) {
        const result = action();
        if (result instanceof Promise) {
          return result.then(() => true);
        }
        return Promise.resolve(true);
      }

      if (isConfirmingRef.current) {
        return Promise.resolve(false);
      }

      if (typeof confirm !== 'function') {
        const result = action();
        if (result instanceof Promise) {
          return result.then(() => true);
        }
        return Promise.resolve(true);
      }

      isConfirmingRef.current = true;
      return Promise.resolve(confirm(overrides?.message ?? confirmDiscardMessage))
        .then(async (confirmed) => {
          if (confirmed) {
            await action();
          }
          return confirmed;
        })
        .finally(() => {
          isConfirmingRef.current = false;
        });
    },
    [isDirty, confirm, confirmDiscardMessage]
  );

  return {
    isEditing,
    draft,
    baseline,
    isDirty,
    entityId,
    startEditing,
    setDraft,
    patchDraft,
    resetDraft,
    mergePreview,
    confirmDiscardAndRun,
  };
}
