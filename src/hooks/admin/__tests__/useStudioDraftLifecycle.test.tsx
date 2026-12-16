import { act, renderHook } from '@testing-library/react';
import { DEFAULT_CONFIRM_DISCARD_MESSAGE } from '@/components/ui/Dialog';
import { useStudioDraftLifecycle } from '../useStudioDraftLifecycle';

const mockConfirm = jest.fn<Promise<boolean>, [string]>();

jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({
    confirm: mockConfirm,
    addToast: jest.fn(),
  }),
}));

interface TestItem {
  id: string;
  name: string;
  order: number;
}

interface TestDraft {
  id?: string;
  name?: string;
  order?: number;
}

const EMPTY_DRAFT: TestDraft = {};

function normalizeTestDraft(draft: TestDraft): TestItem {
  return {
    id: draft.id || 'draft',
    name: draft.name ?? '',
    order: draft.order ?? 0,
  };
}

describe('useStudioDraftLifecycle', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockConfirm.mockResolvedValue(true);
  });

  it('tracks editing state, baseline, normalized isDirty, entityId, and resetDraft', () => {
    const { result } = renderHook(() =>
      useStudioDraftLifecycle<TestDraft, TestItem>({
        initialDraft: EMPTY_DRAFT,
        normalizeDraft: normalizeTestDraft,
      })
    );

    expect(result.current.isEditing).toBe(false);
    expect(result.current.isDirty).toBe(false);
    expect(result.current.baseline).toBeNull();
    expect(result.current.entityId).toBeUndefined();

    act(() => {
      result.current.startEditing({ id: 'item-1', name: 'Original', order: 1 });
    });

    expect(result.current.isEditing).toBe(true);
    expect(result.current.isDirty).toBe(false);
    expect(result.current.entityId).toBe('item-1');

    act(() => {
      result.current.patchDraft({ name: 'Edited' });
    });

    expect(result.current.isDirty).toBe(true);

    // Reverting to baseline value clears dirty state
    act(() => {
      result.current.patchDraft({ name: 'Original' });
    });

    expect(result.current.isDirty).toBe(false);

    act(() => {
      result.current.patchDraft({ name: 'Edited Again' });
    });
    expect(result.current.isDirty).toBe(true);

    act(() => {
      result.current.resetDraft();
    });

    expect(result.current.isEditing).toBe(false);
    expect(result.current.isDirty).toBe(false);
    expect(result.current.baseline).toBeNull();
    expect(result.current.draft).toEqual(EMPTY_DRAFT);
    expect(result.current.entityId).toBeUndefined();
  });

  it('gates preview merging on isEditing and supports replacement, append, and sorting', () => {
    const serverItems: TestItem[] = [
      { id: 'item-1', name: 'First', order: 1 },
      { id: 'item-2', name: 'Second', order: 2 },
    ];

    const { result } = renderHook(() =>
      useStudioDraftLifecycle<TestDraft, TestItem>({
        initialDraft: EMPTY_DRAFT,
        normalizeDraft: normalizeTestDraft,
      })
    );

    // Not editing: returns exact unmodified server array
    expect(result.current.mergePreview(serverItems, normalizeTestDraft)).toBe(serverItems);

    // Editing existing item: replaces matching item and sorts
    act(() => {
      result.current.startEditing({ id: 'item-1', name: 'First Updated', order: 5 });
    });
    const editedPreview = result.current.mergePreview(
      serverItems,
      normalizeTestDraft,
      (a, b) => a.order - b.order
    );
    expect(editedPreview).toEqual([
      { id: 'item-2', name: 'Second', order: 2 },
      { id: 'item-1', name: 'First Updated', order: 5 },
    ]);

    // Creating new item (no id): appends draft item
    act(() => {
      result.current.startEditing({ name: 'Brand New', order: 0 });
    });
    const createdPreview = result.current.mergePreview(
      serverItems,
      normalizeTestDraft,
      (a, b) => a.order - b.order
    );
    expect(createdPreview).toEqual([
      { id: 'draft', name: 'Brand New', order: 0 },
      { id: 'item-1', name: 'First', order: 1 },
      { id: 'item-2', name: 'Second', order: 2 },
    ]);

    // After resetDraft: returns exact server array again
    act(() => {
      result.current.resetDraft();
    });
    expect(result.current.mergePreview(serverItems, normalizeTestDraft)).toBe(serverItems);
  });

  it('guards destructive actions with confirmDiscardAndRun and prevents re-entrant prompts', async () => {
    const action = jest.fn();
    const { result } = renderHook(() =>
      useStudioDraftLifecycle<TestDraft, TestItem>({
        initialDraft: EMPTY_DRAFT,
        normalizeDraft: normalizeTestDraft,
      })
    );

    // Clean state executes immediately without prompting
    await act(async () => {
      await result.current.confirmDiscardAndRun(action);
    });
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(action).toHaveBeenCalledTimes(1);

    // Make draft dirty
    act(() => {
      result.current.startEditing({ id: 'item-1', name: 'Original', order: 0 });
      result.current.patchDraft({ name: 'Unsaved' });
    });

    // Declining confirmation skips action
    mockConfirm.mockResolvedValueOnce(false);
    await act(async () => {
      const confirmed = await result.current.confirmDiscardAndRun(action);
      expect(confirmed).toBe(false);
    });
    expect(mockConfirm).toHaveBeenCalledWith(DEFAULT_CONFIRM_DISCARD_MESSAGE);
    expect(action).toHaveBeenCalledTimes(1);

    // Re-entrancy lock prevents overlapping confirm dialogs
    let resolvePending!: (val: boolean) => void;
    mockConfirm.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolvePending = resolve;
        })
    );

    let firstPromise!: Promise<boolean>;
    let secondPromise!: Promise<boolean>;
    act(() => {
      firstPromise = result.current.confirmDiscardAndRun(action);
      secondPromise = result.current.confirmDiscardAndRun(action);
    });

    expect(mockConfirm).toHaveBeenCalledTimes(2);
    expect(await secondPromise).toBe(false);

    await act(async () => {
      resolvePending(true);
      expect(await firstPromise).toBe(true);
    });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('registers beforeunload protection only while dirty or externalDirty is true', () => {
    const { result, rerender } = renderHook(
      ({ externalDirty, protectBeforeUnload }) =>
        useStudioDraftLifecycle<TestDraft, TestItem>({
          initialDraft: EMPTY_DRAFT,
          normalizeDraft: normalizeTestDraft,
          externalDirty,
          protectBeforeUnload,
        }),
      {
        initialProps: { externalDirty: false, protectBeforeUnload: true },
      }
    );

    const cleanEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);

    act(() => {
      result.current.startEditing({ id: 'item-1', name: 'Original', order: 0 });
      result.current.patchDraft({ name: 'Dirty' });
    });

    const dirtyEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);

    act(() => {
      result.current.resetDraft();
    });

    const afterResetEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(afterResetEvent);
    expect(afterResetEvent.defaultPrevented).toBe(false);

    // externalDirty triggers protection
    rerender({ externalDirty: true, protectBeforeUnload: true });
    const externalDirtyEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(externalDirtyEvent);
    expect(externalDirtyEvent.defaultPrevented).toBe(true);

    // protectBeforeUnload: false disables protection
    rerender({ externalDirty: true, protectBeforeUnload: false });
    const disabledEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(disabledEvent);
    expect(disabledEvent.defaultPrevented).toBe(false);
  });
});
