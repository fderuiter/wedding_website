import React from 'react';
import { render, renderHook, act } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { useReducedMotion } from '../useReducedMotion';

describe('useReducedMotion', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    });
    jest.restoreAllMocks();
  });

  it('returns initial matches state when prefers-reduced-motion is false', () => {
    const addEventListener = jest.fn();
    const removeEventListener = jest.fn();
    const matchMediaMock = jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener,
      removeEventListener,
      dispatchEvent: jest.fn(),
    }));

    window.matchMedia = matchMediaMock;

    const { result } = renderHook(() => useReducedMotion());

    expect(matchMediaMock).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
    expect(result.current).toBe(false);
    expect(addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
  });

  it('returns initial matches state when prefers-reduced-motion is true', () => {
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    const { result } = renderHook(() => useReducedMotion());

    expect(result.current).toBe(true);
  });

  it('updates state on change events and removes listener on unmount', () => {
    let changeHandler: ((_e: MediaQueryListEvent) => void) | null = null;
    const addEventListener = jest.fn((event: string, handler: (_e: MediaQueryListEvent) => void) => {
      if (event === 'change') {
        changeHandler = handler;
      }
    });
    const removeEventListener = jest.fn();

    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener,
      removeEventListener,
      dispatchEvent: jest.fn(),
    }));

    const { result, unmount } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(false);
    expect(changeHandler).not.toBeNull();

    act(() => {
      changeHandler?.({ matches: true } as MediaQueryListEvent);
    });
    expect(result.current).toBe(true);

    act(() => {
      changeHandler?.({ matches: false } as MediaQueryListEvent);
    });
    expect(result.current).toBe(false);

    unmount();
    expect(removeEventListener).toHaveBeenCalledTimes(1);
    expect(removeEventListener).toHaveBeenCalledWith('change', changeHandler);
  });

  it('defaults to false and does not throw when window.matchMedia is missing', () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: undefined,
    });

    const { result, unmount } = renderHook(() => useReducedMotion());

    expect(result.current).toBe(false);
    expect(() => unmount()).not.toThrow();
  });

  it('handles partial MediaQueryList mocks without listener methods safely', () => {
    window.matchMedia = jest.fn().mockReturnValue({
      matches: true,
    } as unknown as MediaQueryList);

    const { result, unmount } = renderHook(() => useReducedMotion());

    expect(result.current).toBe(true);
    expect(() => unmount()).not.toThrow();
  });

  it('handles partial MediaQueryList mocks missing removeEventListener or returning undefined', () => {
    const addEventListener = jest.fn();
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addEventListener,
    } as unknown as MediaQueryList);

    const { result, unmount } = renderHook(() => useReducedMotion());

    expect(result.current).toBe(false);
    expect(addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    expect(() => unmount()).not.toThrow();

    window.matchMedia = jest.fn().mockReturnValue(undefined as unknown as MediaQueryList);
    const { result: undefinedResult, unmount: unmountUndefined } = renderHook(() => useReducedMotion());

    expect(undefinedResult.current).toBe(false);
    expect(() => unmountUndefined()).not.toThrow();
  });

  it('uses false server snapshot during SSR and hydrates cleanly when reduced motion is active on the client', () => {
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    function ReducedMotionProbe() {
      const reduced = useReducedMotion();
      return React.createElement('span', { 'data-testid': 'probe' }, reduced ? 'reduced' : 'full');
    }

    const ssrHtml = renderToString(React.createElement(ReducedMotionProbe));
    expect(ssrHtml).toContain('full');

    const container = document.createElement('div');
    container.innerHTML = ssrHtml;
    document.body.appendChild(container);

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { getByTestId, unmount } = render(React.createElement(ReducedMotionProbe), {
        container,
        hydrate: true,
      });

      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(getByTestId('probe')).toHaveTextContent('reduced');
      unmount();
    } finally {
      consoleErrorSpy.mockRestore();
      container.remove();
    }
  });

  it('registers one shared matchMedia listener across multiple hook instances and removes it when the last unmounts', () => {
    let changeHandler: ((_e: MediaQueryListEvent) => void) | null = null;
    const addEventListener = jest.fn((event: string, handler: (_e: MediaQueryListEvent) => void) => {
      if (event === 'change') {
        changeHandler = handler;
      }
    });
    const removeEventListener = jest.fn();

    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener,
      removeEventListener,
      dispatchEvent: jest.fn(),
    }));

    const first = renderHook(() => useReducedMotion());
    const second = renderHook(() => useReducedMotion());
    const third = renderHook(() => useReducedMotion());

    expect(first.result.current).toBe(false);
    expect(second.result.current).toBe(false);
    expect(third.result.current).toBe(false);
    expect(addEventListener).toHaveBeenCalledTimes(1);
    expect(addEventListener).toHaveBeenCalledWith('change', expect.any(Function));

    act(() => {
      changeHandler?.({ matches: true } as MediaQueryListEvent);
    });

    expect(first.result.current).toBe(true);
    expect(second.result.current).toBe(true);
    expect(third.result.current).toBe(true);

    first.unmount();
    second.unmount();
    expect(removeEventListener).not.toHaveBeenCalled();

    third.unmount();
    expect(removeEventListener).toHaveBeenCalledTimes(1);
    expect(removeEventListener).toHaveBeenCalledWith('change', changeHandler);
  });

  it('supports legacy addListener/removeListener fallback when addEventListener is absent', () => {
    let legacyHandler: ((_e: MediaQueryListEvent) => void) | null = null;
    const addListener = jest.fn((handler: (_e: MediaQueryListEvent) => void) => {
      legacyHandler = handler;
    });
    const removeListener = jest.fn();

    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addListener,
      removeListener,
    } as unknown as MediaQueryList);

    const { result, unmount } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(false);
    expect(addListener).toHaveBeenCalledTimes(1);

    act(() => {
      legacyHandler?.({ matches: true } as MediaQueryListEvent);
    });
    expect(result.current).toBe(true);

    unmount();
    expect(removeListener).toHaveBeenCalledTimes(1);
    expect(removeListener).toHaveBeenCalledWith(legacyHandler);
  });

  it('rebinds cleanly when window.matchMedia is replaced while subscribers are mounted', () => {
    const firstRemove = jest.fn();
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addEventListener: jest.fn(),
      removeEventListener: firstRemove,
    } as unknown as MediaQueryList);

    const first = renderHook(() => useReducedMotion());
    expect(first.result.current).toBe(false);

    const secondAdd = jest.fn();
    const secondRemove = jest.fn();
    window.matchMedia = jest.fn().mockReturnValue({
      matches: true,
      addEventListener: secondAdd,
      removeEventListener: secondRemove,
    } as unknown as MediaQueryList);

    const second = renderHook(() => useReducedMotion());
    expect(second.result.current).toBe(true);
    expect(firstRemove).toHaveBeenCalledTimes(1);
    expect(secondAdd).toHaveBeenCalledTimes(1);

    first.unmount();
    expect(secondRemove).not.toHaveBeenCalled();

    second.unmount();
    expect(secondRemove).toHaveBeenCalledTimes(1);
  });
});
