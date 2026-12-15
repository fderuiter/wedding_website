import { act, renderHook } from '@testing-library/react';
import { useMediaQuery } from '../useMediaQuery';

describe('useMediaQuery', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('returns the deterministic defaultValue when window.matchMedia is unavailable', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: undefined,
    });

    const { result: falseDefault } = renderHook(() => useMediaQuery('(min-width: 768px)'));
    expect(falseDefault.current).toBe(false);

    const { result: trueDefault } = renderHook(() => useMediaQuery('(min-width: 768px)', true));
    expect(trueDefault.current).toBe(true);
  });

  it('reads initial matchMedia state, reacts to change events, and unsubscribes on unmount', () => {
    let matches = true;
    const listeners = new Set<() => void>();
    const addEventListener = jest.fn((event: string, listener: () => void) => {
      if (event === 'change') {
        listeners.add(listener);
      }
    });
    const removeEventListener = jest.fn((event: string, listener: () => void) => {
      if (event === 'change') {
        listeners.delete(listener);
      }
    });

    const matchMediaMock = jest.fn((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener,
      removeEventListener,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: matchMediaMock,
    });

    const { result, unmount } = renderHook(() => useMediaQuery('(min-width: 768px)'));
    expect(result.current).toBe(true);
    expect(addEventListener).toHaveBeenCalledWith('change', expect.any(Function));

    act(() => {
      matches = false;
      listeners.forEach((listener) => listener());
    });
    expect(result.current).toBe(false);

    act(() => {
      matches = true;
      listeners.forEach((listener) => listener());
    });
    expect(result.current).toBe(true);

    unmount();
    expect(removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    expect(listeners.size).toBe(0);
  });

  it('falls back to legacy addListener / removeListener when addEventListener is unavailable', () => {
    let matches = false;
    const listeners = new Set<() => void>();
    const addListener = jest.fn((listener: () => void) => {
      listeners.add(listener);
    });
    const removeListener = jest.fn((listener: () => void) => {
      listeners.delete(listener);
    });

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: jest.fn((query: string) => ({
        matches,
        media: query,
        onchange: null,
        addListener,
        removeListener,
        dispatchEvent: jest.fn(),
      })),
    });

    const { result, unmount } = renderHook(() => useMediaQuery('(min-width: 768px)'));
    expect(result.current).toBe(false);
    expect(addListener).toHaveBeenCalledTimes(1);

    act(() => {
      matches = true;
      listeners.forEach((listener) => listener());
    });
    expect(result.current).toBe(true);

    unmount();
    expect(removeListener).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });
});
