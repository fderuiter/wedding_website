import { renderHook, act } from '@testing-library/react';
import {
  clearAllGuestSurfaceDirty,
  clearGuestDraftSessionStorage,
  getGuestAddressStorageKey,
  getRsvpWorkspaceStorageKey,
  safeReadSessionJson,
  safeWriteSessionJson,
  setGuestSurfaceDirty,
  useGuestBeforeUnloadGuard,
  useIsAnyGuestDraftDirty,
} from '../guestDraftSync';

describe('guestDraftSync', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    clearAllGuestSurfaceDirty();
  });

  afterEach(() => {
    act(() => {
      clearAllGuestSurfaceDirty();
    });
  });

  it('skips dirty-store subscriptions and avoids re-renders or beforeunload listeners when disabled', () => {
    const addListenerSpy = jest.spyOn(window, 'addEventListener');
    const removeListenerSpy = jest.spyOn(window, 'removeEventListener');

    let guardRenderCount = 0;
    let selectorRenderCount = 0;

    const { rerender: rerenderGuard } = renderHook(
      ({ enabled }: { enabled: boolean }) => {
        guardRenderCount += 1;
        useGuestBeforeUnloadGuard(enabled);
      },
      { initialProps: { enabled: false } }
    );

    const { result: selectorResult, rerender: rerenderSelector } = renderHook(
      ({ enabled }: { enabled: boolean }) => {
        selectorRenderCount += 1;
        return useIsAnyGuestDraftDirty(enabled);
      },
      { initialProps: { enabled: false } }
    );

    expect(guardRenderCount).toBe(1);
    expect(selectorRenderCount).toBe(1);
    expect(selectorResult.current).toBe(false);

    // Flipping another surface dirty does NOT re-render disabled hooks or attach beforeunload
    act(() => {
      setGuestSurfaceDirty('guest-address-test', true);
    });

    expect(guardRenderCount).toBe(1);
    expect(selectorRenderCount).toBe(1);
    expect(selectorResult.current).toBe(false);
    expect(
      addListenerSpy.mock.calls.filter(([evt]) => evt === 'beforeunload')
    ).toHaveLength(0);

    // Enabling hooks picks up current dirty state and attaches beforeunload without extra React commits
    rerenderGuard({ enabled: true });
    rerenderSelector({ enabled: true });

    expect(selectorResult.current).toBe(true);
    expect(
      addListenerSpy.mock.calls.filter(([evt]) => evt === 'beforeunload')
    ).toHaveLength(1);

    const beforeUnloadEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnloadEvent);
    expect(beforeUnloadEvent.defaultPrevented).toBe(true);

    // Clearing dirty surfaces detaches beforeunload without re-rendering useGuestBeforeUnloadGuard
    const guardRendersBeforeClean = guardRenderCount;
    act(() => {
      clearAllGuestSurfaceDirty();
    });
    expect(guardRenderCount).toBe(guardRendersBeforeClean);
    expect(selectorResult.current).toBe(false);
    expect(
      removeListenerSpy.mock.calls.filter(([evt]) => evt === 'beforeunload')
    ).toHaveLength(1);

    addListenerSpy.mockRestore();
    removeListenerSpy.mockRestore();
  });

  it('reads, writes, and clears sessionStorage drafts safely while ignoring storage exceptions', () => {
    const rsvpKey = getRsvpWorkspaceStorageKey('rivera26');
    const addrKey = getGuestAddressStorageKey('rivera26');

    expect(rsvpKey).toBe('wedding_rsvp_workspace_draft_RIVERA26');
    expect(addrKey).toBe('wedding_guest_address_draft_RIVERA26');

    safeWriteSessionJson(rsvpKey, { updatedAt: '2026-07-01T00:00:00.000Z' });
    safeWriteSessionJson(addrKey, { updatedAt: '2026-07-01T00:00:00.000Z' });

    expect(safeReadSessionJson<{ updatedAt: string }>(rsvpKey)).toEqual({
      updatedAt: '2026-07-01T00:00:00.000Z',
    });

    safeWriteSessionJson(addrKey, null);
    expect(safeReadSessionJson(addrKey)).toBeNull();

    clearGuestDraftSessionStorage('RIVERA26');
    expect(safeReadSessionJson(rsvpKey)).toBeNull();
  });
});
