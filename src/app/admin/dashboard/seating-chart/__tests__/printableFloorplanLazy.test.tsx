import { ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import * as seatingBarrel from '@/features/seating';
import { PrintableFloorplan as ActualPrintableFloorplan } from '@/features/seating/components/PrintableFloorplan';
import { useSeatingState } from '@/features/seating';
import SeatingChartAdminPage from '../page';
import {
  getCachedPrintableFloorplan,
  loadPrintableFloorplan,
  type PrintableFloorplanComponent,
} from '../printableFloorplanLoader';

type PrintableFloorplanProps = ComponentProps<typeof ActualPrintableFloorplan>;

const printableRenderSpy = jest.fn();

function SpiedPrintableFloorplan(props: PrintableFloorplanProps) {
  printableRenderSpy(props);
  return <ActualPrintableFloorplan {...props} />;
}

let mockCachedComponent: PrintableFloorplanComponent | null = null;
let mockInFlightPromise: Promise<PrintableFloorplanComponent> | null = null;
let mockLoadImplementation: () => Promise<PrintableFloorplanComponent> = () =>
  Promise.resolve(SpiedPrintableFloorplan as unknown as PrintableFloorplanComponent);

jest.mock('@/features/seating/hooks/useSeatingState', () => ({
  useSeatingState: jest.fn(),
}));

jest.mock('../printableFloorplanLoader', () => ({
  getCachedPrintableFloorplan: jest.fn(() => mockCachedComponent),
  loadPrintableFloorplan: jest.fn(() => {
    if (mockCachedComponent) {
      return Promise.resolve(mockCachedComponent);
    }
    if (!mockInFlightPromise) {
      mockInFlightPromise = mockLoadImplementation()
        .then((component) => {
          mockCachedComponent = component;
          return component;
        })
        .catch((err) => {
          mockInFlightPromise = null;
          throw err;
        });
    }
    return mockInFlightPromise;
  }),
}));

const baseTable = {
  id: 'table-1',
  name: 'Table 1 - Head Table',
  shape: 'round' as const,
  capacity: 6,
  x: 100,
  y: 100,
  width: 100,
  height: 100,
  rotation: 0,
  invitationCodes: [
    {
      id: 'guest-seated-1',
      guestName: 'Alice Mercer',
      code: 'ALICE1',
      tableId: 'table-1',
      seatNumber: 1,
      used: true,
      extraFields: { attending: true },
    },
  ],
};

const baseUnassignedGuest = {
  id: 'guest-unassigned-1',
  guestName: 'Bob Sterling',
  code: 'BOB001',
  tableId: null,
  seatNumber: null,
  used: true,
  extraFields: { attending: true },
};

function createSeatingState(overrides: Record<string, unknown> = {}) {
  return {
    tables: [baseTable],
    allGuests: [...baseTable.invitationCodes, baseUnassignedGuest],
    unassignedGuests: [baseUnassignedGuest],
    isLoading: false,
    errorMsg: null,
    canUndo: false,
    undoLabel: null,
    assignGuestToTable: jest.fn(),
    assignGuestsToTable: jest.fn(),
    unassignGuest: jest.fn(),
    clearTableSeats: jest.fn(),
    undoLastBatchAction: jest.fn(),
    applyAutoAssignResult: jest.fn(),
    saveTable: jest.fn(),
    deleteTable: jest.fn(),
    updateTablePosition: jest.fn(),
    updateTableRotation: jest.fn(),
    ...overrides,
  };
}

describe('PrintableFloorplan lazy loading and print-only mounting', () => {
  const originalPrint = window.print;
  const originalMatchMedia = window.matchMedia;
  const originalRequestIdleCallback = (window as Window & { requestIdleCallback?: unknown })
    .requestIdleCallback;
  const originalCancelIdleCallback = (window as Window & { cancelIdleCallback?: unknown })
    .cancelIdleCallback;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCachedComponent = null;
    mockInFlightPromise = null;
    mockLoadImplementation = () =>
      Promise.resolve(SpiedPrintableFloorplan as unknown as PrintableFloorplanComponent);
    (useSeatingState as jest.Mock).mockReturnValue(createSeatingState());
    window.print = jest.fn();
  });

  afterEach(() => {
    jest.useRealTimers();
    window.print = originalPrint;
    window.matchMedia = originalMatchMedia;
    Object.defineProperty(window, 'requestIdleCallback', {
      configurable: true,
      writable: true,
      value: originalRequestIdleCallback,
    });
    Object.defineProperty(window, 'cancelIdleCallback', {
      configurable: true,
      writable: true,
      value: originalCancelIdleCallback,
    });
  });

  test('does not statically re-export PrintableFloorplan from src/features/seating/index.ts', () => {
    expect('PrintableFloorplan' in seatingBarrel).toBe(false);
    expect((seatingBarrel as Record<string, unknown>).PrintableFloorplan).toBeUndefined();
  });

  test('actual printableFloorplanLoader dynamically imports and caches PrintableFloorplan in memory', async () => {
    const actualLoader = jest.requireActual<typeof import('../printableFloorplanLoader')>(
      '../printableFloorplanLoader'
    );
    const first = await actualLoader.loadPrintableFloorplan();
    const second = await actualLoader.loadPrintableFloorplan();
    expect(first).toBe(ActualPrintableFloorplan);
    expect(second).toBe(first);
    expect(actualLoader.getCachedPrintableFloorplan()).toBe(ActualPrintableFloorplan);
  });

  test('mounts 0 hidden print DOM nodes on initial render and triggers 0 PrintableFloorplan renders across moves, rotations, and guest assignments', () => {
    // Keep idle callback deferred so it does not fire during this test
    Object.defineProperty(window, 'requestIdleCallback', {
      configurable: true,
      writable: true,
      value: jest.fn(() => 1),
    });
    Object.defineProperty(window, 'cancelIdleCallback', {
      configurable: true,
      writable: true,
      value: jest.fn(),
    });

    const { rerender } = render(<SeatingChartAdminPage />);

    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);
    expect(printableRenderSpy).toHaveBeenCalledTimes(0);

    // Table move + rotation
    const movedTable = { ...baseTable, x: 260, y: 180, rotation: 45 };
    (useSeatingState as jest.Mock).mockReturnValue(createSeatingState({ tables: [movedTable] }));
    rerender(<SeatingChartAdminPage />);
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);
    expect(printableRenderSpy).toHaveBeenCalledTimes(0);

    // Guest assignment
    const assignedGuest = { ...baseUnassignedGuest, tableId: 'table-1', seatNumber: 2 };
    const tableWithAssigned = {
      ...movedTable,
      invitationCodes: [...movedTable.invitationCodes, assignedGuest],
    };
    (useSeatingState as jest.Mock).mockReturnValue(
      createSeatingState({
        tables: [tableWithAssigned],
        allGuests: [...tableWithAssigned.invitationCodes],
        unassignedGuests: [],
      })
    );
    rerender(<SeatingChartAdminPage />);
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);
    expect(printableRenderSpy).toHaveBeenCalledTimes(0);
  });

  test('Print Floorplan button dynamically loads and mounts PrintableFloorplan before window.print(), prevents duplicate clicks while loading, and unmounts on afterprint', async () => {
    let resolveLoad!: (component: PrintableFloorplanComponent) => void;
    mockLoadImplementation = () =>
      new Promise<PrintableFloorplanComponent>((resolve) => {
        resolveLoad = resolve;
      });

    let mountedDuringPrintCall = false;
    window.print = jest.fn(() => {
      mountedDuringPrintCall =
        document.querySelectorAll('[aria-labelledby="printable-roster-title"]').length === 1;
    });

    Object.defineProperty(window, 'requestIdleCallback', {
      configurable: true,
      writable: true,
      value: jest.fn(() => 42),
    });
    Object.defineProperty(window, 'cancelIdleCallback', {
      configurable: true,
      writable: true,
      value: jest.fn(),
    });

    render(<SeatingChartAdminPage />);

    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);

    const printButton = screen.getByRole('button', { name: 'Print Floorplan' });
    fireEvent.click(printButton);
    expect(printButton).toBeDisabled();
    expect(printButton).toHaveAttribute('aria-busy', 'true');

    // Duplicate click while loading must not start another print trigger
    fireEvent.click(printButton);
    expect(loadPrintableFloorplan).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveLoad(SpiedPrintableFloorplan as unknown as PrintableFloorplanComponent);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(window.print).toHaveBeenCalledTimes(1);
    });
    expect(mountedDuringPrintCall).toBe(true);
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(1);
    expect(printButton).not.toBeDisabled();

    act(() => {
      window.dispatchEvent(new Event('afterprint'));
    });

    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);
  });

  test('displays an error toast when PrintableFloorplan chunk fails to load and recovers on retry', async () => {
    let shouldFail = true;
    mockLoadImplementation = () =>
      shouldFail
        ? Promise.reject(new Error('ChunkLoadError: Loading chunk PrintableFloorplan failed'))
        : Promise.resolve(SpiedPrintableFloorplan as unknown as PrintableFloorplanComponent);

    Object.defineProperty(window, 'requestIdleCallback', {
      configurable: true,
      writable: true,
      value: jest.fn(() => 7),
    });
    Object.defineProperty(window, 'cancelIdleCallback', {
      configurable: true,
      writable: true,
      value: jest.fn(),
    });

    render(<SeatingChartAdminPage />);

    const printButton = screen.getByRole('button', { name: 'Print Floorplan' });
    fireEvent.click(printButton);

    await waitFor(() => {
      expect(
        screen.getByText('Failed to load printable floorplan. Please try again.')
      ).toBeInTheDocument();
    });
    expect(window.print).not.toHaveBeenCalled();
    expect(printButton).not.toBeDisabled();
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);

    // Retry succeeds after transient failure clears
    shouldFail = false;
    fireEvent.click(printButton);

    await waitFor(() => {
      expect(window.print).toHaveBeenCalledTimes(1);
    });
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(1);
  });

  test('preloads on requestIdleCallback and hover/focus without mounting DOM nodes, synchronously mounts via flushSync on beforeprint, and unmounts on afterprint', async () => {
    let idleCallback: IdleRequestCallback | null = null;
    const cancelIdleMock = jest.fn();

    Object.defineProperty(window, 'requestIdleCallback', {
      configurable: true,
      writable: true,
      value: jest.fn((cb: IdleRequestCallback) => {
        idleCallback = cb;
        return 99;
      }),
    });
    Object.defineProperty(window, 'cancelIdleCallback', {
      configurable: true,
      writable: true,
      value: cancelIdleMock,
    });

    const { unmount } = render(<SeatingChartAdminPage />);

    expect(idleCallback).not.toBeNull();
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);

    // Trigger idle preload and flush microtasks so the module cache is populated
    await act(async () => {
      idleCallback!({ didTimeout: false, timeRemaining: () => 50 });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getCachedPrintableFloorplan()).not.toBeNull();
    // Preload must NOT mount any hidden print DOM nodes or render PrintableFloorplan
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);
    expect(printableRenderSpy).toHaveBeenCalledTimes(0);

    // Hover and focus also keep print DOM unmounted
    const printButton = screen.getByRole('button', { name: 'Print Floorplan' });
    fireEvent.mouseEnter(printButton);
    fireEvent.focus(printButton);
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);
    expect(printableRenderSpy).toHaveBeenCalledTimes(0);

    // Dispatching beforeprint must mount synchronously via flushSync before act flushes
    act(() => {
      window.dispatchEvent(new Event('beforeprint'));
      expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(1);
    });

    // Dispatching afterprint unmounts the print tree
    act(() => {
      window.dispatchEvent(new Event('afterprint'));
    });
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);

    unmount();
    expect(cancelIdleMock).toHaveBeenCalledWith(99);
  });

  test('falls back to setTimeout when requestIdleCallback is absent and supports legacy MediaQueryList.addListener/removeListener', async () => {
    jest.useFakeTimers();

    Object.defineProperty(window, 'requestIdleCallback', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    Object.defineProperty(window, 'cancelIdleCallback', {
      configurable: true,
      writable: true,
      value: undefined,
    });

    let mediaChangeListener: ((event: MediaQueryListEvent) => void) | null = null;
    const addListenerMock = jest.fn((cb: (event: MediaQueryListEvent) => void) => {
      mediaChangeListener = cb;
    });
    const removeListenerMock = jest.fn();

    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: addListenerMock,
      removeListener: removeListenerMock,
      dispatchEvent: jest.fn(),
    }));

    const { unmount } = render(<SeatingChartAdminPage />);

    expect(addListenerMock).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);

    // Advance fallback timer to trigger preload without mounting DOM nodes
    await act(async () => {
      jest.advanceTimersByTime(1600);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getCachedPrintableFloorplan()).not.toBeNull();
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);

    // Entering print media query synchronously mounts PrintableFloorplan via flushSync
    expect(mediaChangeListener).not.toBeNull();
    act(() => {
      mediaChangeListener!({ matches: true, media: 'print' } as MediaQueryListEvent);
      expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(1);
    });

    // Exiting print media query unmounts PrintableFloorplan
    act(() => {
      mediaChangeListener!({ matches: false, media: 'print' } as MediaQueryListEvent);
    });
    expect(document.querySelectorAll('[aria-labelledby="printable-roster-title"]')).toHaveLength(0);

    unmount();
    expect(removeListenerMock).toHaveBeenCalledTimes(1);
  });
});
