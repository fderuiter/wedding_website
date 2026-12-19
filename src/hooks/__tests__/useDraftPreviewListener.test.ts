import { renderHook, act } from '@testing-library/react';
import {
  DRAFT_UPDATE,
  type DraftPreviewType,
  useDraftPreviewListener,
} from '../useDraftPreviewListener';

describe('useDraftPreviewListener', () => {
  const originalParentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');

  const setIframeMode = (isIframe: boolean) => {
    Object.defineProperty(window, 'parent', {
      configurable: true,
      writable: true,
      value: isIframe ? {} : window,
    });
  };

  beforeEach(() => {
    setIframeMode(false);
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    if (originalParentDescriptor) {
      Object.defineProperty(window, 'parent', originalParentDescriptor);
    } else {
      Object.defineProperty(window, 'parent', {
        configurable: true,
        writable: true,
        value: window,
      });
    }
    window.history.replaceState({}, '', '/');
    jest.restoreAllMocks();
  });

  it('does not attach a message listener outside an iframe and without ?preview=true', () => {
    const addListenerSpy = jest.spyOn(window, 'addEventListener');
    const handler = jest.fn();

    renderHook(() => useDraftPreviewListener('config', handler));

    expect(addListenerSpy).not.toHaveBeenCalledWith('message', expect.any(Function));

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'config',
            draftData: { colorPrimary: '#111111' },
          },
        }),
      );
    });

    expect(handler).not.toHaveBeenCalled();
  });

  it('accepts same-origin DRAFT_UPDATE messages inside an iframe and filters by draftType', () => {
    setIframeMode(true);
    const handler = jest.fn();

    renderHook(() => useDraftPreviewListener('config', handler));

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'config',
            draftData: { colorPrimary: '#222222' },
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'attractions',
            draftData: [{ id: '1' }],
          },
        }),
      );
    });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ colorPrimary: '#222222' });
  });

  it('accepts same-origin messages when ?preview=true is present in the URL', () => {
    window.history.replaceState({}, '', '/photos?preview=true');
    const handler = jest.fn();

    renderHook(() => useDraftPreviewListener('content', handler));

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'content',
            draftData: [{ id: 'photo-1' }],
          },
        }),
      );
    });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith([{ id: 'photo-1' }]);
  });

  it('supports a multi-type handler receiving validated (draftType, draftData)', () => {
    setIframeMode(true);
    const received: Array<{ draftType: DraftPreviewType; draftData: unknown }> = [];

    renderHook(() =>
      useDraftPreviewListener((draftType, draftData) => {
        received.push({ draftType, draftData });
      }),
    );

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'config',
            draftData: { partner1Name: 'Clara' },
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'attractions',
            draftData: [{ id: 'a1' }],
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'unknown-type',
            draftData: {},
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: 'OTHER_MESSAGE',
            draftType: 'config',
            draftData: {},
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: null,
        }),
      );
    });

    expect(received).toEqual([
      { draftType: 'config', draftData: { partner1Name: 'Clara' } },
      { draftType: 'attractions', draftData: [{ id: 'a1' }] },
    ]);
  });

  it('rejects cross-origin and empty-origin messages', () => {
    setIframeMode(true);
    const handler = jest.fn();

    renderHook(() => useDraftPreviewListener('wedding-party', handler));

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example.com',
          data: {
            type: DRAFT_UPDATE,
            draftType: 'wedding-party',
            draftData: [{ id: 'spoofed' }],
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: '',
          data: {
            type: DRAFT_UPDATE,
            draftType: 'wedding-party',
            draftData: [{ id: 'empty-origin' }],
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: DRAFT_UPDATE,
            draftType: 'wedding-party',
            draftData: [{ id: 'default-empty-origin' }],
          },
        }),
      );
    });

    expect(handler).not.toHaveBeenCalled();
  });

  it('honors the enabled option override over default preview detection', () => {
    const handler = jest.fn();

    // Outside iframe and without ?preview=true, enabled: true attaches listener
    const { rerender } = renderHook(
      ({ enabled }: { enabled?: boolean }) =>
        useDraftPreviewListener('config', handler, { enabled }),
      { initialProps: { enabled: true } },
    );

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'config',
            draftData: { colorPrimary: '#abcdef' },
          },
        }),
      );
    });
    expect(handler).toHaveBeenCalledTimes(1);

    // Even inside an iframe, enabled: false detaches listener
    setIframeMode(true);
    rerender({ enabled: false });

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'config',
            draftData: { colorPrimary: '#000000' },
          },
        }),
      );
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('uses the latest callback via ref without detaching and reattaching the window listener on re-render', () => {
    setIframeMode(true);
    const addListenerSpy = jest.spyOn(window, 'addEventListener');
    const removeListenerSpy = jest.spyOn(window, 'removeEventListener');

    const firstHandler = jest.fn();
    const secondHandler = jest.fn();

    const { rerender } = renderHook(
      ({ cb }: { cb: (draftData: unknown) => void }) =>
        useDraftPreviewListener('config', cb),
      { initialProps: { cb: firstHandler } },
    );

    const initialAddCalls = addListenerSpy.mock.calls.filter(([type]) => type === 'message').length;
    expect(initialAddCalls).toBe(1);

    rerender({ cb: secondHandler });

    const afterRerenderAddCalls = addListenerSpy.mock.calls.filter(
      ([type]) => type === 'message',
    ).length;
    const afterRerenderRemoveCalls = removeListenerSpy.mock.calls.filter(
      ([type]) => type === 'message',
    ).length;

    expect(afterRerenderAddCalls).toBe(1);
    expect(afterRerenderRemoveCalls).toBe(0);

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'config',
            draftData: { themePreset: 'editorial' },
          },
        }),
      );
    });

    expect(firstHandler).not.toHaveBeenCalled();
    expect(secondHandler).toHaveBeenCalledTimes(1);
    expect(secondHandler).toHaveBeenCalledWith({ themePreset: 'editorial' });
  });

  it('removes the window message listener on unmount', () => {
    setIframeMode(true);
    const removeListenerSpy = jest.spyOn(window, 'removeEventListener');
    const handler = jest.fn();

    const { unmount } = renderHook(() => useDraftPreviewListener('config', handler));
    unmount();

    expect(removeListenerSpy).toHaveBeenCalledWith('message', expect.any(Function));

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: DRAFT_UPDATE,
            draftType: 'config',
            draftData: { colorPrimary: '#444444' },
          },
        }),
      );
    });

    expect(handler).not.toHaveBeenCalled();
  });
});
