import React from 'react';
import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { render as tlRender, screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe } from 'jest-axe';
import { QueryClient, QueryClientProvider, MutationCache } from '@tanstack/react-query';
import type { DropResult } from '@hello-pangea/dnd';
import { ToastProvider, useToast } from '@/components/ui/ToastProvider';
import AdminRegistryPage from '../page';
import type { RegistryItem } from '@/features/registry';
import { checkAdminClient as mockCheckAdminClient } from '@/core/auth/auth.client';
import { createMockMedia } from '@/testing/factories/mediaFactory';
import { createMockContributor, createMockRegistryItem } from '@/testing/factories/registryFactory';
import { setStaticDemoRuntimeFlagForTests } from '@/lib/staticDemo/runtime';

let capturedDragEndHandlers: Array<(_result: DropResult) => void> = [];
let draggableRenderCount = 0;

jest.mock('@hello-pangea/dnd', () => {
  const actual = jest.requireActual('@hello-pangea/dnd');
  const ActualDragDropContext = actual.DragDropContext;
  const ActualDraggable = actual.Draggable;
  return {
    ...actual,
    DragDropContext: (props: React.ComponentProps<typeof ActualDragDropContext>) => {
      capturedDragEndHandlers.push(props.onDragEnd);
      return <ActualDragDropContext {...props} />;
    },
    Draggable: (props: React.ComponentProps<typeof ActualDraggable>) => {
      draggableRenderCount += 1;
      return <ActualDraggable {...props} />;
    },
  };
});

const mockReplace = jest.fn();
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
  }),
}));

jest.mock('@/core/auth/auth.client');
(mockCheckAdminClient as jest.Mock).mockResolvedValue(true);

const mockItem: RegistryItem = createMockRegistryItem({
  id: '1',
  name: 'Sample Item',
  description: 'desc',
  category: 'Home',
  price: 100,
  image: createMockMedia({ url: '/img.jpg', altText: 'Sample Item' }),
  vendorUrl: null,
  quantity: 1,
  isGroupGift: false,
  purchased: false,
  amountContributed: 0,
  contributors: [],
});

const mockFetch = jest.fn();
const originalMatchMedia = window.matchMedia;

function mockViewportMatchMedia(initialMatches: boolean) {
  let currentMatches = initialMatches;
  const listeners = new Set<(_event: MediaQueryListEvent) => void>();
  const addEventListener = jest.fn(
    (type: string, listener: (_event: MediaQueryListEvent) => void) => {
      if (type === 'change') {
        listeners.add(listener);
      }
    }
  );
  const removeEventListener = jest.fn(
    (type: string, listener: (_event: MediaQueryListEvent) => void) => {
      if (type === 'change') {
        listeners.delete(listener);
      }
    }
  );

  const matchMediaMock = jest.fn((query: string) => ({
    get matches() {
      return currentMatches;
    },
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener,
    removeEventListener,
    dispatchEvent: jest.fn(),
  }));

  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: matchMediaMock,
  });

  return {
    matchMediaMock,
    addEventListener,
    removeEventListener,
    setViewportMatches: (nextMatches: boolean) => {
      currentMatches = nextMatches;
      for (const listener of listeners) {
        listener({ matches: nextMatches, media: '(min-width: 768px)' } as MediaQueryListEvent);
      }
    },
  };
}

beforeEach(() => {
  capturedDragEndHandlers = [];
  draggableRenderCount = 0;
  setStaticDemoRuntimeFlagForTests(false);
  window.history.replaceState({}, '', '/admin/dashboard/registry');
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: originalMatchMedia,
  });
  (global.fetch as unknown) = mockFetch as unknown as typeof fetch;
  (window.fetch as unknown) = mockFetch as unknown as typeof fetch;
  (mockCheckAdminClient as jest.Mock).mockResolvedValue(true);
});

afterEach(() => {
  setStaticDemoRuntimeFlagForTests(null);
  window.history.replaceState({}, '', '/admin/dashboard/registry');
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: originalMatchMedia,
  });
  jest.clearAllMocks();
});

describe('AdminRegistryPage', () => {
  const renderWithProviders = (ui: React.ReactElement) => {
    return tlRender(
      <ToastProvider>
        <TestWrapper>{ui}</TestWrapper>
      </ToastProvider>
    );
  };

  const TestWrapper = ({ children }: { children: React.ReactNode }) => {
    const { addToast } = useToast();
    const queryClient = React.useMemo(
      () =>
        new QueryClient({
          defaultOptions: { queries: { retry: false } },
          mutationCache: new MutationCache({
            onSuccess: (_data, _variables, _context, mutation) => {
              if (mutation.meta?.successMessage)
                addToast(mutation.meta.successMessage as string, 'success');
            },
            onError: (_err, _variables, _context, mutation) => {
              addToast((mutation.meta?.errorMessage as string) || 'Failed to delete item', 'error');
            },
          }),
        }),
      [addToast]
    );

    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };

  it('shows admin controls', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [mockItem],
    });

    const { unmount } = renderWithProviders(<AdminRegistryPage />);

    expect(await screen.findByRole('button', { name: 'Add New Item' })).toBeInTheDocument();
    expect(await screen.findByRole('table', { name: 'Wedding registry items' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Scrollable table' })).not.toBeInTheDocument();
    expect(
      (await screen.findAllByRole('button', { name: 'Edit registry item: Sample Item' })).length
    ).toBeGreaterThan(0);
    expect(
      (await screen.findAllByRole('button', { name: 'Delete registry item: Sample Item' })).length
    ).toBeGreaterThan(0);

    unmount();
  });

  it('renders loading state while fetching items', async () => {
    let resolveItemsFetch: ((_value: unknown) => void) | null = null;
    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/registry/items?limit=500') {
        return new Promise((resolve) => {
          resolveItemsFetch = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => [],
      });
    });

    renderWithProviders(<AdminRegistryPage />);
    expect(screen.getByText('Loading items...')).toBeInTheDocument();
    await waitFor(() => expect(resolveItemsFetch).not.toBeNull());
    expect(capturedDragEndHandlers).toHaveLength(0);

    await act(async () => {
      resolveItemsFetch?.({
        ok: true,
        json: async () => [mockItem],
      });
    });

    expect((await screen.findAllByText('Sample Item')).length).toBeGreaterThan(0);
  });

  it('shows error when item fetch fails', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false });

    renderWithProviders(<AdminRegistryPage />);

    expect(await screen.findByText(/Error: API Error/i)).toBeInTheDocument();
  });

  it('deletes item successfully', async () => {
    let items = [mockItem];
    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => items });
      }
      if (url === `/api/registry/items/${mockItem.id}` && options?.method === 'DELETE') {
        items = [];
        return Promise.resolve({ ok: true });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    renderWithProviders(<AdminRegistryPage />);

    expect((await screen.findAllByText('Sample Item')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete registry item: Sample Item' })[0]);

    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(screen.queryAllByText('Sample Item').length).toBe(0);
    });

    expect(await screen.findByText('Deleted registry item successfully.')).toBeInTheDocument();
  });

  it('shows error and keeps item when delete fails', async () => {
    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [mockItem] });
      }
      if (url === `/api/registry/items/${mockItem.id}` && options?.method === 'DELETE') {
        return Promise.resolve({ ok: false, json: async () => ({ error: 'Delete failed' }) });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    renderWithProviders(<AdminRegistryPage />);

    expect((await screen.findAllByText('Sample Item')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete registry item: Sample Item' })[0]);

    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(screen.getByText('Failed to delete item')).toBeInTheDocument();
    });

    expect(screen.getAllByText('Sample Item').length).toBeGreaterThan(0);
  });

  it('navigates to add registry item page when Add New Item is clicked', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [mockItem],
    });

    renderWithProviders(<AdminRegistryPage />);

    const addButton = await screen.findByRole('button', { name: 'Add New Item' });
    fireEvent.click(addButton);

    expect(mockPush).toHaveBeenCalledWith('/registry/add-item');
  });

  it('navigates to edit registry item page when Edit is clicked', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [mockItem],
    });

    renderWithProviders(<AdminRegistryPage />);

    const editButtons = await screen.findAllByRole('button', {
      name: 'Edit registry item: Sample Item',
    });
    fireEvent.click(editButtons[0]);

    expect(mockPush).toHaveBeenCalledWith('/registry/edit-item/1');
  });

  it('toggles Most Wanted priority inline and moves promoted item ahead of standard items', async () => {
    const itemA = createMockRegistryItem({
      id: 'item-a',
      name: 'Toaster Oven',
      isMostWanted: false,
      displayOrder: 0,
    });
    const itemB = createMockRegistryItem({
      id: 'item-b',
      name: 'Espresso Machine',
      isMostWanted: false,
      displayOrder: 1,
    });

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [itemA, itemB] });
      }
      if (url === '/api/admin/registry-items/item-b' && options?.method === 'PUT') {
        const body = JSON.parse(String(options.body));
        return Promise.resolve({
          ok: true,
          json: async () => ({ id: 'item-b', isMostWanted: body.isMostWanted }),
        });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    renderWithProviders(<AdminRegistryPage />);

    const priorityButtons = await screen.findAllByRole('button', {
      name: 'Most Wanted: Espresso Machine',
    });
    expect(priorityButtons[0]).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(priorityButtons[0]);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/registry-items/item-b',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ isMostWanted: true }),
        })
      );
    });

    const updatedButtons = screen.getAllByRole('button', {
      name: 'Most Wanted: Espresso Machine',
    });
    expect(updatedButtons[0]).toHaveAttribute('aria-pressed', 'true');

    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Espresso Machine');
    expect(rows[2]).toHaveTextContent('Toaster Oven');
    const liveRegion = screen.getByTestId('registry-live-announcement');
    expect(liveRegion).toHaveAttribute('role', 'status');
    expect(liveRegion).toHaveAttribute('aria-live', 'polite');
    expect(liveRegion).toHaveTextContent('Marked Espresso Machine as Most Wanted');
  });

  it('rolls back Most Wanted priority toggle when the API update fails', async () => {
    const itemA = createMockRegistryItem({
      id: 'item-a',
      name: 'Toaster Oven',
      isMostWanted: false,
      displayOrder: 0,
    });
    const itemB = createMockRegistryItem({
      id: 'item-b',
      name: 'Espresso Machine',
      isMostWanted: false,
      displayOrder: 1,
    });

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [itemA, itemB] });
      }
      if (url === '/api/admin/registry-items/item-b' && options?.method === 'PUT') {
        return Promise.resolve({ ok: false, json: async () => ({ error: 'Update failed' }) });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    renderWithProviders(<AdminRegistryPage />);

    const priorityButtons = await screen.findAllByRole('button', {
      name: 'Most Wanted: Espresso Machine',
    });
    fireEvent.click(priorityButtons[0]);

    await waitFor(() => {
      expect(screen.getByText('Failed to update registry item priority.')).toBeInTheDocument();
    });

    expect(
      screen.getAllByRole('button', { name: 'Most Wanted: Espresso Machine' })[0]
    ).toHaveAttribute('aria-pressed', 'false');
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Toaster Oven');
    expect(rows[2]).toHaveTextContent('Espresso Machine');
  });

  it('reorders items via arrow buttons within priority groups and announces live updates', async () => {
    const mw1 = createMockRegistryItem({
      id: 'mw-1',
      name: 'Priority One',
      isMostWanted: true,
      displayOrder: 0,
    });
    const mw2 = createMockRegistryItem({
      id: 'mw-2',
      name: 'Priority Two',
      isMostWanted: true,
      displayOrder: 1,
    });
    const std1 = createMockRegistryItem({
      id: 'std-1',
      name: 'Standard One',
      isMostWanted: false,
      displayOrder: 0,
    });
    const std2 = createMockRegistryItem({
      id: 'std-2',
      name: 'Standard Two',
      isMostWanted: false,
      displayOrder: 1,
    });

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [mw1, mw2, std1, std2] });
      }
      if (url === '/api/admin/registry-items' && options?.method === 'PUT') {
        return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    renderWithProviders(<AdminRegistryPage />);

    expect(
      (await screen.findAllByRole('button', { name: 'Move Priority One up' }))[0]
    ).toBeDisabled();
    expect(
      screen.getAllByRole('button', { name: 'Move Priority One down' })[0]
    ).not.toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Move Priority Two down' })[0]).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Move Standard One up' })[0]).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Move Standard Two down' })[0]).toBeDisabled();

    fireEvent.click(screen.getAllByRole('button', { name: 'Move Standard One down' })[0]);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/registry-items',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({
            action: 'reorder',
            orderedIds: ['mw-1', 'mw-2', 'std-2', 'std-1'],
          }),
        })
      );
    });

    expect(screen.getByTestId('registry-live-announcement')).toHaveTextContent(
      'Moved Standard One down to position 2 of 2'
    );
    const rowsAfterDown = within(screen.getByRole('table')).getAllByRole('row');
    expect(rowsAfterDown[3]).toHaveTextContent('Standard Two');
    expect(rowsAfterDown[4]).toHaveTextContent('Standard One');

    fireEvent.click(screen.getAllByRole('button', { name: 'Move Priority Two up' })[0]);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/registry-items',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({
            action: 'reorder',
            orderedIds: ['mw-2', 'mw-1', 'std-2', 'std-1'],
          }),
        })
      );
    });
    expect(screen.getByTestId('registry-live-announcement')).toHaveTextContent(
      'Moved Priority Two up to position 1 of 2'
    );
  });

  it('reorders items on drag end within a priority group and ignores cross-group drops', async () => {
    const mw1 = createMockRegistryItem({
      id: 'mw-1',
      name: 'Priority One',
      isMostWanted: true,
      displayOrder: 0,
    });
    const std1 = createMockRegistryItem({
      id: 'std-1',
      name: 'Standard One',
      isMostWanted: false,
      displayOrder: 1,
    });
    const std2 = createMockRegistryItem({
      id: 'std-2',
      name: 'Standard Two',
      isMostWanted: false,
      displayOrder: 2,
    });

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [mw1, std1, std2] });
      }
      if (url === '/api/admin/registry-items' && options?.method === 'PUT') {
        return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    renderWithProviders(<AdminRegistryPage />);
    await screen.findAllByText('Standard One');

    const latestHandler = capturedDragEndHandlers[capturedDragEndHandlers.length - 1];
    expect(latestHandler).toBeDefined();

    await act(async () => {
      latestHandler({
        draggableId: 'mw-1',
        type: 'DEFAULT',
        source: { droppableId: 'desktop-registry-items', index: 0 },
        destination: { droppableId: 'desktop-registry-items', index: 2 },
        reason: 'DROP',
        mode: 'FLUID',
        combine: null,
      });
    });

    expect(mockFetch).not.toHaveBeenCalledWith('/api/admin/registry-items', expect.anything());

    const activeHandler = capturedDragEndHandlers[capturedDragEndHandlers.length - 1];
    await act(async () => {
      activeHandler({
        draggableId: 'std-1',
        type: 'DEFAULT',
        source: { droppableId: 'desktop-registry-items', index: 1 },
        destination: { droppableId: 'desktop-registry-items', index: 2 },
        reason: 'DROP',
        mode: 'FLUID',
        combine: null,
      });
    });

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/registry-items',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({
            action: 'reorder',
            orderedIds: ['mw-1', 'std-2', 'std-1'],
          }),
        })
      );
    });

    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows[2]).toHaveTextContent('Standard Two');
    expect(rows[3]).toHaveTextContent('Standard One');
  });

  it('rolls back optimistic item order when reorder mutation fails', async () => {
    const std1 = createMockRegistryItem({
      id: 'std-1',
      name: 'First Gift',
      isMostWanted: false,
      displayOrder: 0,
    });
    const std2 = createMockRegistryItem({
      id: 'std-2',
      name: 'Second Gift',
      isMostWanted: false,
      displayOrder: 1,
    });

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [std1, std2] });
      }
      if (url === '/api/admin/registry-items' && options?.method === 'PUT') {
        return Promise.resolve({ ok: false, json: async () => ({ error: 'Reorder failed' }) });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    renderWithProviders(<AdminRegistryPage />);
    const moveDownButtons = await screen.findAllByRole('button', { name: 'Move First Gift down' });
    fireEvent.click(moveDownButtons[0]);

    await waitFor(() => {
      expect(screen.getByText('Failed to reorder registry items.')).toBeInTheDocument();
    });

    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('First Gift');
    expect(rows[2]).toHaveTextContent('Second Gift');
  });

  it('passes jest-axe accessibility checks with inline priority toggles and reorder controls', async () => {
    const priorityItem = createMockRegistryItem({
      id: 'a11y-1',
      name: 'Priority Dutch Oven',
      isMostWanted: true,
      displayOrder: 0,
    });
    const standardItem = createMockRegistryItem({
      id: 'a11y-2',
      name: 'Linen Napkin Set',
      isMostWanted: false,
      displayOrder: 1,
    });

    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [priorityItem, standardItem] });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    const { container } = renderWithProviders(
      <main>
        <AdminRegistryPage />
      </main>
    );

    await screen.findAllByText('Priority Dutch Oven');
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('mounts desktop layout by default and mobile layout when matchMedia is below 768px with priority toggling, arrow reordering, edit, delete, and fund badges', async () => {
    const std1 = createMockRegistryItem({
      id: 'mob-1',
      name: 'Mobile Gift One',
      isMostWanted: false,
      displayOrder: 0,
    });
    const std2 = createMockRegistryItem({
      id: 'mob-2',
      name: 'Mobile Gift Two',
      itemType: 'CASH_FUND',
      paymentHandle: null,
      purchased: false,
      isSample: false,
      isMostWanted: false,
      displayOrder: 1,
    });

    let currentItems = [std1, std2];

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => currentItems });
      }
      if (url.includes('/api/registry/capabilities')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            cardCheckoutEnabled: false,
            defaultPaymentHandle: null,
          }),
        });
      }
      if (url === '/api/admin/registry-items' && options?.method === 'PUT') {
        return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
      }
      if (url === '/api/admin/registry-items/mob-2' && options?.method === 'PUT') {
        return Promise.resolve({ ok: true, json: async () => ({ id: 'mob-2', isMostWanted: true }) });
      }
      if (url === '/api/registry/items/mob-1' && options?.method === 'DELETE') {
        currentItems = [std2];
        return Promise.resolve({ ok: true });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    const desktopView = renderWithProviders(<AdminRegistryPage />);

    expect(
      await screen.findAllByRole('button', { name: 'Move Mobile Gift One down' })
    ).toHaveLength(1);
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.queryByTestId('funding-status-mobile-mob-1')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId('unconfigured-fund-badge-mob-2')).toHaveTextContent(
        'Checkout Disabled'
      );
    });
    expect(screen.getAllByText('Checkout Disabled')).toHaveLength(1);
    desktopView.unmount();

    mockViewportMatchMedia(false);
    renderWithProviders(<AdminRegistryPage />);

    const moveDownButtons = await screen.findAllByRole('button', {
      name: 'Move Mobile Gift One down',
    });
    expect(moveDownButtons).toHaveLength(1);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByTestId('unconfigured-fund-badge-mob-2')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getAllByText('Checkout Disabled')).toHaveLength(1);
    });

    fireEvent.click(moveDownButtons[0]);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/registry-items',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ action: 'reorder', orderedIds: ['mob-2', 'mob-1'] }),
        })
      );
    });

    const moveUpButtons = screen.getAllByRole('button', { name: 'Move Mobile Gift One up' });
    expect(moveUpButtons).toHaveLength(1);
    fireEvent.click(moveUpButtons[0]);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/registry-items',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ action: 'reorder', orderedIds: ['mob-1', 'mob-2'] }),
        })
      );
    });

    const mobilePriorityButtons = screen.getAllByRole('button', {
      name: 'Most Wanted: Mobile Gift Two',
    });
    expect(mobilePriorityButtons).toHaveLength(1);
    fireEvent.click(mobilePriorityButtons[0]);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/registry-items/mob-2',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ isMostWanted: true }),
        })
      );
    });

    const mobileEditButtons = screen.getAllByRole('button', {
      name: 'Edit registry item: Mobile Gift Two',
    });
    expect(mobileEditButtons).toHaveLength(1);
    expect(mobileEditButtons[0]).toHaveClass('flex-1');
    fireEvent.click(mobileEditButtons[0]);
    expect(mockPush).toHaveBeenCalledWith('/registry/edit-item/mob-2');

    const mobileDeleteButtons = screen.getAllByRole('button', {
      name: 'Delete registry item: Mobile Gift One',
    });
    expect(mobileDeleteButtons).toHaveLength(1);
    expect(mobileDeleteButtons[0]).toHaveClass('flex-1');
    fireEvent.click(mobileDeleteButtons[0]);

    const confirmButton = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/registry/items/mob-1',
        expect.objectContaining({ method: 'DELETE' })
      );
    });
    await waitFor(() => {
      expect(screen.queryAllByText('Mobile Gift One')).toHaveLength(0);
    });
  });

  it('uses fallback aria-labels and item ID announcements when item name is empty across desktop and mobile viewports', async () => {
    const unnamedA = createMockRegistryItem({
      id: 'unnamed-a',
      name: '',
      isSample: true,
      purchased: true,
      isMostWanted: false,
      displayOrder: 0,
    });
    const unnamedB = createMockRegistryItem({
      id: 'unnamed-b',
      name: '',
      isMostWanted: false,
      displayOrder: 1,
    });

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [unnamedA, unnamedB] });
      }
      if (url === '/api/admin/registry-items' && options?.method === 'PUT') {
        return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    const desktopView = renderWithProviders(<AdminRegistryPage />);

    expect(await screen.findAllByRole('button', { name: 'Most Wanted: unnamed item' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Edit unnamed item' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Delete unnamed item' })).toHaveLength(2);
    expect(screen.getAllByLabelText('Reorder unnamed-a')).toHaveLength(1);
    expect(screen.getAllByText('Sample')).toHaveLength(1);
    desktopView.unmount();

    mockViewportMatchMedia(false);
    renderWithProviders(<AdminRegistryPage />);

    expect(await screen.findAllByRole('button', { name: 'Most Wanted: unnamed item' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Edit unnamed item' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Delete unnamed item' })).toHaveLength(2);
    expect(screen.getAllByLabelText('Reorder unnamed-a')).toHaveLength(1);
    expect(screen.getAllByText('Sample')).toHaveLength(1);
    expect(screen.getByText('Claimed')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Move unnamed-a down' }));

    await waitFor(() => {
      expect(screen.getByTestId('registry-live-announcement')).toHaveTextContent(
        'Moved unnamed-a down to position 2 of 2'
      );
    });
  });

  it('mounts only one DragDropContext tree at a time and switches cleanly on viewport resize', async () => {
    const { setViewportMatches, removeEventListener } = mockViewportMatchMedia(true);
    const items = [
      createMockRegistryItem({ id: 'resize-1', name: 'Resize Item One', displayOrder: 0 }),
      createMockRegistryItem({ id: 'resize-2', name: 'Resize Item Two', displayOrder: 1 }),
      createMockRegistryItem({ id: 'resize-3', name: 'Resize Item Three', displayOrder: 2 }),
    ];

    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => items });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });

    const { unmount } = renderWithProviders(<AdminRegistryPage />);

    await screen.findByText('Resize Item One');
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByTestId('funding-status-desktop-resize-1')).toBeInTheDocument();
    expect(screen.queryByTestId('funding-status-mobile-resize-1')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Edit registry item: Resize Item One' })).toHaveLength(1);
    expect(draggableRenderCount).toBe(3);

    act(() => {
      setViewportMatches(false);
    });

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByTestId('funding-status-desktop-resize-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('funding-status-mobile-resize-1')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Edit registry item: Resize Item One' })).toHaveLength(1);

    act(() => {
      setViewportMatches(true);
    });

    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByTestId('funding-status-desktop-resize-1')).toBeInTheDocument();
    expect(screen.queryByTestId('funding-status-mobile-resize-1')).not.toBeInTheDocument();

    unmount();
    expect(removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
  });

  it('triggers zero Draggable rerenders while typing in Edit Contribution dialog and resets fields when switching contributors', async () => {
    const catalogItems = [
      createMockRegistryItem({
        id: 'perf-item-1',
        name: 'Perf Gift One',
        price: 300,
        amountContributed: 150,
        isGroupGift: true,
        contributors: [
          createMockContributor({
            id: 'contrib-alpha',
            name: 'Alpha Guest',
            email: 'alpha@example.com',
            amount: 100,
            status: 'CONFIRMED',
            message: 'Congrats Alpha',
          }),
          createMockContributor({
            id: 'contrib-beta',
            name: 'Beta Guest',
            email: 'beta@example.com',
            amount: 50,
            status: 'RESERVED',
            message: 'Congrats Beta',
          }),
        ],
      }),
      createMockRegistryItem({
        id: 'perf-item-2',
        name: 'Perf Gift Two',
        price: 180,
      }),
      createMockRegistryItem({
        id: 'perf-item-3',
        name: 'Perf Gift Three',
        price: 220,
      }),
    ];

    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => catalogItems });
      }
      return Promise.resolve({ ok: true, json: async () => [] });
    });

    renderWithProviders(<AdminRegistryPage />);

    const editAlphaBtn = await screen.findByRole('button', {
      name: 'Edit contribution from Alpha Guest',
    });
    expect(draggableRenderCount).toBe(3);

    draggableRenderCount = 0;
    fireEvent.click(editAlphaBtn);

    const dialog = await screen.findByRole('dialog', { name: 'Edit Contribution' });
    expect(draggableRenderCount).toBe(0);

    const nameInput = within(dialog).getByLabelText('Contributor Name') as HTMLInputElement;
    const amountInput = within(dialog).getByLabelText('Contribution Amount ($)') as HTMLInputElement;
    const emailInput = within(dialog).getByLabelText('Contributor Email (Optional)') as HTMLInputElement;
    const statusSelect = within(dialog).getByLabelText('Claim Status') as HTMLSelectElement;
    const messageInput = within(dialog).getByLabelText('Personal Message (Optional)') as HTMLTextAreaElement;

    expect(nameInput.value).toBe('Alpha Guest');
    expect(amountInput.value).toBe('100');
    expect(emailInput.value).toBe('alpha@example.com');
    expect(statusSelect.value).toBe('CONFIRMED');
    expect(messageInput.value).toBe('Congrats Alpha');

    draggableRenderCount = 0;

    for (let i = 1; i <= 10; i += 1) {
      fireEvent.change(nameInput, { target: { value: `Alpha Guest ${i}` } });
      fireEvent.change(messageInput, { target: { value: `Updated message ${i}` } });
    }
    fireEvent.change(amountInput, { target: { value: '125.50' } });
    fireEvent.change(emailInput, { target: { value: 'alpha.updated@example.com' } });
    fireEvent.change(statusSelect, { target: { value: 'RESERVED' } });

    expect(draggableRenderCount).toBe(0);
    expect(nameInput.value).toBe('Alpha Guest 10');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Edit Contribution' })).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Edit contribution from Beta Guest' }));
    const betaDialog = await screen.findByRole('dialog', { name: 'Edit Contribution' });
    expect((within(betaDialog).getByLabelText('Contributor Name') as HTMLInputElement).value).toBe(
      'Beta Guest'
    );
    expect(
      (within(betaDialog).getByLabelText('Contribution Amount ($)') as HTMLInputElement).value
    ).toBe('50');
    expect(
      (within(betaDialog).getByLabelText('Contributor Email (Optional)') as HTMLInputElement).value
    ).toBe('beta@example.com');
    expect((within(betaDialog).getByLabelText('Claim Status') as HTMLSelectElement).value).toBe(
      'RESERVED'
    );
    expect(
      (within(betaDialog).getByLabelText('Personal Message (Optional)') as HTMLTextAreaElement)
        .value
    ).toBe('Congrats Beta');
    expect(draggableRenderCount).toBe(0);
  });

  it('displays contributor lifecycle badges and executes Confirm, Polite Reminder, and Void actions without deleting records', async () => {
    const itemWithContributors = createMockRegistryItem({
      id: 'item-lifecycle-1',
      name: 'Honeymoon Fund',
      isGroupGift: true,
      price: 500,
      amountContributed: 250,
      purchased: false,
      contributors: [
        createMockContributor({
          id: 'c-res-1',
          name: 'Alex Reserved',
          email: 'alex@example.com',
          amount: 100,
          refundedAmount: 0,
          status: 'RESERVED',
          date: '2026-06-01T12:00:00.000Z',
        }),
        createMockContributor({
          id: 'c-part-1',
          name: 'Casey Partial',
          email: 'casey@example.com',
          amount: 200,
          refundedAmount: 50,
          status: 'CONFIRMED',
          date: '2026-06-02T12:00:00.000Z',
          stripeChargeId: 'ch_partial_1',
        }),
        createMockContributor({
          id: 'c-ref-1',
          name: 'Riley Refunded',
          email: 'riley@example.com',
          amount: 75,
          refundedAmount: 75,
          status: 'REFUNDED',
          date: '2026-06-03T12:00:00.000Z',
        }),
      ],
    });

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [itemWithContributors] });
      }
      if (url === '/api/registry/capabilities') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: {
              cardCheckoutEnabled: true,
              stripePublishableKey: 'pk_test_123',
              defaultPaymentHandleType: 'Venmo',
              defaultPaymentHandle: '@couple',
            },
          }),
        });
      }
      if (url.startsWith('/api/admin/contributors/') && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: { action: JSON.parse(String(options.body)).action },
          }),
        });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    const { container } = renderWithProviders(
      <main>
        <AdminRegistryPage />
      </main>
    );

    expect((await screen.findAllByText('Reserved')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Confirmed').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Partial Refund (-$50.00)').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Refunded').length).toBeGreaterThan(0);

    // Refunded contributor has no destructive/active action buttons
    expect(
      screen.queryByRole('button', { name: 'Void contribution from Riley Refunded' })
    ).not.toBeInTheDocument();

    // Polite Reminder action
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Send polite reminder to Alex Reserved' })[0]
    );
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/contributors/c-res-1/action',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ action: 'remind' }),
        })
      );
    });

    // Confirm action
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Confirm contribution from Alex Reserved' })[0]
    );
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/contributors/c-res-1/action',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ action: 'confirm' }),
        })
      );
    });

    // Void action prompts confirmation dialog and preserves row history
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Void contribution from Casey Partial' })[0]
    );
    const dialogConfirmBtn = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(dialogConfirmBtn);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/contributors/c-part-1/action',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ action: 'void' }),
        })
      );
    });

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('supports unclaiming purchased gifts and editing/deleting contributors with verified Stripe payment confirmation warnings', async () => {
    const claimedItem = createMockRegistryItem({
      id: 'item-claimed-stripe',
      name: 'Crystal Decanter',
      price: 120,
      purchased: true,
      amountContributed: 120,
      purchaserName: 'Morgan Stripe',
      contributors: [
        {
          ...createMockContributor({
            id: 'c-stripe-edit',
            name: 'Morgan Stripe',
            email: 'morgan@example.com',
            amount: 120,
            status: 'CONFIRMED',
          }),
          stripePaymentIntentId: 'pi_live_987',
        },
      ],
    });

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [claimedItem] });
      }
      if (url === '/api/admin/contributors/c-stripe-edit' && options?.method === 'PATCH') {
        const body = JSON.parse(String(options.body));
        return Promise.resolve({
          ok: true,
          json: async () => ({
            contributor: {
              ...claimedItem.contributors[0],
              name: body.name,
              amount: body.amount,
            },
            item: {
              ...claimedItem,
              amountContributed: body.amount,
              purchased: body.amount >= 120,
            },
          }),
        });
      }
      if (url === '/api/admin/registry/items/item-claimed-stripe/unclaim' && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            item: {
              ...claimedItem,
              purchased: false,
              amountContributed: 0,
              purchaserName: null,
            },
          }),
        });
      }
      if (url === '/api/admin/contributors/c-stripe-edit' && options?.method === 'DELETE') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            deletedId: 'c-stripe-edit',
            item: {
              ...claimedItem,
              purchased: false,
              amountContributed: 0,
              contributors: [],
            },
          }),
        });
      }
      return Promise.reject(new Error(`Unhandled request: ${url}`));
    });

    const { container } = renderWithProviders(
      <main>
        <AdminRegistryPage />
      </main>
    );

    const editBtns = await screen.findAllByRole('button', {
      name: 'Edit contribution from Morgan Stripe',
    });
    fireEvent.click(editBtns[0]);

    const editDialog = await screen.findByRole('dialog', { name: 'Edit Contribution' });
    expect(within(editDialog).getByRole('alert')).toHaveTextContent('pi_live_987');

    fireEvent.change(within(editDialog).getByLabelText('Contribution Amount ($)'), {
      target: { value: '120' },
    });
    fireEvent.change(within(editDialog).getByLabelText('Contributor Name'), {
      target: { value: 'Morgan Updated' },
    });
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Save Changes' }));

    const confirmEditBtn = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmEditBtn);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/contributors/c-stripe-edit',
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('"confirmVerifiedPayment":true'),
        })
      );
    });

    // Reset Claims button prompts verified Stripe payment warning and sends confirmVerifiedPayment: true
    const unclaimBtns = await screen.findAllByRole('button', {
      name: 'Reset claims for registry item: Crystal Decanter',
    });
    fireEvent.click(unclaimBtns[0]);
    const confirmUnclaimBtn = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmUnclaimBtn);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/registry/items/item-claimed-stripe/unclaim',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ confirmVerifiedPayment: true }),
        })
      );
    });

    // Delete contributor button prompts verified Stripe payment warning and sends confirmVerifiedPayment: true
    const deleteContribBtns = screen.getAllByRole('button', {
      name: /Delete contribution from Morgan/i,
    });
    fireEvent.click(deleteContribBtns[0]);
    const confirmDeleteBtn = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmDeleteBtn);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/contributors/c-stripe-edit',
        expect.objectContaining({
          method: 'DELETE',
          body: JSON.stringify({ confirmVerifiedPayment: true }),
        })
      );
    });

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('routes Edit button to /registry/edit-item/fallback?id=<id> when demo runtime is active', async () => {
    setStaticDemoRuntimeFlagForTests(true);
    try {
      const customDemoItem = createMockRegistryItem({
        ...mockItem,
        id: 'demo-custom-item-42',
        name: 'Custom Demo Vase',
      });
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => [customDemoItem],
      });

      const { unmount } = renderWithProviders(<AdminRegistryPage />);
      const editButtons = await screen.findAllByRole('button', {
        name: 'Edit registry item: Custom Demo Vase',
      });
      fireEvent.click(editButtons[0]);

      expect(mockPush).toHaveBeenCalledWith(
        '/registry/edit-item/fallback?id=demo-custom-item-42'
      );
      unmount();
    } finally {
      setStaticDemoRuntimeFlagForTests(null);
    }
  });

  it('isolates background with inert, closes Edit Contribution dialog on Escape, and restores focus to trigger button', async () => {
    const itemWithContrib = createMockRegistryItem({
      id: 'item-focus-dialog',
      name: 'Cast Iron Skillet',
      price: 80,
      purchased: true,
      amountContributed: 80,
      contributors: [
        createMockContributor({
          id: 'c-focus-1',
          name: 'Taylor Keyboard',
          email: 'taylor@example.com',
          amount: 80,
          status: 'CONFIRMED',
        }),
      ],
    });

    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({ ok: true, json: async () => [itemWithContrib] });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    renderWithProviders(
      <main>
        <AdminRegistryPage />
      </main>
    );

    const mainEl = screen.getByRole('main');
    const editButtons = await screen.findAllByRole('button', {
      name: 'Edit contribution from Taylor Keyboard',
    });
    const triggerBtn = editButtons[0];
    triggerBtn.focus();
    fireEvent.click(triggerBtn);

    const dialog = await screen.findByRole('dialog', { name: 'Edit Contribution' });
    expect(dialog).toBeInTheDocument();
    expect(mainEl.closest('[inert]')).not.toBeNull();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Edit Contribution' })).not.toBeInTheDocument();
    });
    expect(mainEl.closest('[inert]')).toBeNull();
    expect(triggerBtn).toHaveFocus();
  });

  it('renders Price & Target goals, inline funding bars, unit counts, payment handle pills, group-lock notes, and Reset Claims contributor confirmation', async () => {
    const multiUnitItem = createMockRegistryItem({
      id: 'item-multi-units',
      name: 'Linen Place Setting',
      itemType: 'PHYSICAL',
      price: 250,
      quantity: 4,
      isGroupGift: false,
      purchased: false,
      amountContributed: 500,
      contributors: [
        createMockContributor({
          id: 'c-unit-1',
          name: 'Harper Lee',
          amount: 250,
          status: 'CONFIRMED',
        }),
        createMockContributor({
          id: 'c-unit-2',
          name: 'Quinn Avery',
          amount: 250,
          status: 'RESERVED',
        }),
      ],
    });

    const partialGroupItem = createMockRegistryItem({
      id: 'item-locked-group',
      name: 'Espresso Machine',
      itemType: 'PHYSICAL',
      price: 400,
      quantity: 1,
      isGroupGift: true,
      purchased: false,
      amountContributed: 100,
      paymentHandleType: 'PayPal',
      paymentHandle: 'couple@example.com',
      contributors: [
        createMockContributor({
          id: 'c-group-1',
          name: 'Devon Guest',
          amount: 100,
          status: 'CONFIRMED',
        }),
      ],
    });

    mockFetch.mockImplementation((url: string, options?: RequestInit) => {
      if (url === '/api/registry/items?limit=500') {
        return Promise.resolve({
          ok: true,
          json: async () => [multiUnitItem, partialGroupItem],
        });
      }
      if (url === '/api/admin/registry/items/item-multi-units/unclaim' && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            item: {
              ...multiUnitItem,
              purchased: false,
              amountContributed: 0,
              contributors: [],
            },
          }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    const { container } = renderWithProviders(
      <main>
        <AdminRegistryPage />
      </main>
    );

    expect(await screen.findByText('Price & Target')).toBeInTheDocument();
    expect(screen.getAllByText('$250.00 each').length).toBeGreaterThan(0);
    expect(screen.getAllByText('4 units ($1,000.00)').length).toBeGreaterThan(0);

    const desktopMultiStatus = screen.getByTestId('funding-status-desktop-item-multi-units');
    expect(desktopMultiStatus).toHaveTextContent('2 of 4 claimed');
    expect(desktopMultiStatus).toHaveTextContent('$500.00 of $1,000.00 · $500.00 remaining');
    expect(
      within(desktopMultiStatus).getByRole('progressbar', {
        name: 'Linen Place Setting funding progress',
      })
    ).toHaveAttribute('aria-valuenow', '50');

    const desktopGroupStatus = screen.getByTestId('funding-status-desktop-item-locked-group');
    expect(desktopGroupStatus).toHaveTextContent('Group Gift · $100.00 of $400.00');
    expect(desktopGroupStatus).toHaveTextContent('$300.00 remaining');
    expect(
      within(desktopGroupStatus).getByRole('progressbar', {
        name: 'Espresso Machine funding progress',
      })
    ).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByTestId('group-lock-note-desktop-item-locked-group')).toHaveTextContent(
      'Group mode locked while partially funded'
    );

    const pills = screen.getAllByTestId('item-payment-handle-pill-item-locked-group');
    expect(pills[0]).toHaveTextContent('PayPal · couple@example.com (Manual Copy)');

    // Trigger Reset Claims on partially claimed multi-unit item and verify contributor summary in dialog
    const resetBtns = screen.getAllByRole('button', {
      name: 'Reset claims for registry item: Linen Place Setting',
    });
    fireEvent.click(resetBtns[0]);

    const confirmDialog = await screen.findByRole('alertdialog');
    expect(confirmDialog).toHaveTextContent(
      /2 active claims \(Harper Lee, Quinn Avery\) totaling \$500\.00/i
    );
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/admin/registry/items/item-multi-units/unclaim',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ confirmVerifiedPayment: false }),
        })
      );
    });

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('renders header shortcuts, live in-memory summary strip, filters Pending Holds, and disables reordering when filtered', async () => {
    const reservedItem = createMockRegistryItem({
      id: 'item-reserved',
      name: 'KitchenAid Stand Mixer',
      category: 'Kitchen',
      price: 350,
      isMostWanted: true,
      purchased: false,
      amountContributed: 150,
      contributors: [
        createMockContributor({
          id: 'c-res-1',
          name: 'Sarah Jenkins',
          amount: 150,
          status: 'RESERVED',
        }),
      ],
    });

    const claimedItem = createMockRegistryItem({
      id: 'item-claimed',
      name: 'Espresso Machine',
      category: 'Coffee',
      price: 600,
      isMostWanted: true,
      purchased: true,
      amountContributed: 600,
      contributors: [
        createMockContributor({
          id: 'c-conf-1',
          name: 'Alex Rivera',
          amount: 600,
          status: 'CONFIRMED',
        }),
      ],
    });

    const availableItem = createMockRegistryItem({
      id: 'item-available',
      name: 'Honeymoon Dinner Fund',
      category: 'Experiences',
      itemType: 'CASH_FUND',
      price: 500,
      isMostWanted: false,
      purchased: false,
      amountContributed: 200,
      contributors: [
        createMockContributor({
          id: 'c-res-2',
          name: 'Marcus Chen',
          amount: 200,
          status: 'RESERVED',
        }),
      ],
    });

    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/api/registry/items')) {
        return Promise.resolve({
          ok: true,
          json: async () => [reservedItem, claimedItem, availableItem],
        });
      }
      if (url.includes('/api/registry/stores')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: [] }),
        });
      }
      if (url.includes('/api/registry/capabilities')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: {
              groupGiftingEnabled: true,
              cardCheckoutEnabled: true,
              defaultPaymentHandle: '@couple',
            },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true, data: {} }),
      });
    });

    window.history.replaceState({}, '', '/admin/dashboard/registry?tab=overview');

    const { container } = renderWithProviders(
      <main>
        <AdminRegistryPage />
      </main>
    );

    expect(await screen.findByText('KitchenAid Stand Mixer')).toBeInTheDocument();

    // Header shortcuts
    expect(screen.getByTestId('registry-header-thank-you-link')).toHaveAttribute(
      'href',
      '/admin/dashboard/thank-you-notes'
    );
    expect(screen.getByTestId('registry-header-settings-link')).toHaveAttribute(
      'href',
      '/admin/dashboard/settings'
    );

    // Live summary strip derived from safeItems (150 + 600 + 200 = 950; 2 RESERVED holds; 1 of 3 claimed; 2 Most Wanted)
    expect(screen.getByTestId('registry-summary-total-funded')).toHaveTextContent('$950.00');
    const pendingHoldsButton = screen.getByTestId('registry-summary-pending-holds');
    expect(pendingHoldsButton).not.toHaveAttribute('aria-label');
    expect(pendingHoldsButton).toHaveTextContent('2');
    expect(screen.getByRole('button', { name: /^Pending Holds\s+2$/ })).toBe(pendingHoldsButton);
    expect(screen.getByTestId('registry-summary-claimed')).toHaveTextContent('1 of 3');
    expect(screen.getByTestId('registry-summary-most-wanted')).toHaveTextContent('2');

    // Clicking Pending Holds summary card activates Pending Holds filter and syncs URL query param
    fireEvent.click(pendingHoldsButton);
    expect(pendingHoldsButton).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('registry-filter-pending-holds')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(window.location.search).toBe('?tab=overview&filter=pending-holds');
    expect(screen.getByText('KitchenAid Stand Mixer')).toBeInTheDocument();
    expect(screen.getByText('Honeymoon Dinner Fund')).toBeInTheDocument();
    expect(screen.queryByText('Espresso Machine')).not.toBeInTheDocument();

    // Reorder hint is shown, move buttons and native drag handle buttons are disabled while filtered
    expect(screen.getByTestId('registry-reorder-disabled-hint')).toHaveTextContent(
      'Clear filters to reorder items'
    );
    expect(
      screen.getByRole('button', { name: 'Move KitchenAid Stand Mixer down' })
    ).toBeDisabled();
    const disabledDragHandle = screen.getByRole('button', {
      name: 'Reordering disabled for KitchenAid Stand Mixer',
    });
    expect(disabledDragHandle).toBeDisabled();
    expect(disabledDragHandle.tagName).toBe('BUTTON');

    // Verify zero axe-core violations while filtered (disabled drag handles + active Pending Holds KPI)
    const filteredAxeResults = await axe(container);
    expect(filteredAxeResults).toHaveNoViolations();

    // Drag end handler is guarded while filtered and must not call reorder endpoint
    const latestDragEnd = capturedDragEndHandlers[capturedDragEndHandlers.length - 1];
    await act(async () => {
      latestDragEnd?.({
        draggableId: 'item-reserved',
        type: 'DEFAULT',
        source: { droppableId: 'desktop-registry-items', index: 0 },
        destination: { droppableId: 'desktop-registry-items', index: 1 },
        reason: 'DROP',
        mode: 'FLUID',
        combine: null,
      });
    });
    expect(mockFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/reorder'),
      expect.anything()
    );

    // Clicking Pending Holds summary card again toggles the filter back off and clears ?filter=
    fireEvent.click(pendingHoldsButton);
    expect(pendingHoldsButton).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('registry-filter-all')).toHaveAttribute('aria-pressed', 'true');
    expect(window.location.search).toBe('?tab=overview');
    expect(screen.getByText('Espresso Machine')).toBeInTheDocument();

    // Claimed / Funded filter syncs ?filter=claimed
    fireEvent.click(screen.getByTestId('registry-filter-claimed'));
    expect(window.location.search).toBe('?tab=overview&filter=claimed');
    expect(screen.getByText('Espresso Machine')).toBeInTheDocument();
    expect(screen.queryByText('KitchenAid Stand Mixer')).not.toBeInTheDocument();

    // Reset back to All removes ?filter= while preserving other params
    fireEvent.click(screen.getByTestId('registry-filter-all'));
    expect(window.location.search).toBe('?tab=overview');
    expect(screen.queryByTestId('registry-reorder-disabled-hint')).not.toBeInTheDocument();

    const searchInput = screen.getByTestId('registry-search-input');
    fireEvent.change(searchInput, { target: { value: 'Sarah Jenkins' } });
    expect(screen.getByText('KitchenAid Stand Mixer')).toBeInTheDocument();
    expect(screen.queryByText('Espresso Machine')).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'Coffee' } });
    expect(screen.getByText('Espresso Machine')).toBeInTheDocument();
    expect(screen.queryByText('KitchenAid Stand Mixer')).not.toBeInTheDocument();

    // Empty filtered state and Reset Filters button clears both search and URL ?filter=
    fireEvent.click(screen.getByTestId('registry-filter-most-wanted'));
    expect(window.location.search).toBe('?tab=overview&filter=most-wanted');
    fireEvent.change(searchInput, { target: { value: 'non-existent-gift-xyz' } });
    expect(screen.getByTestId('registry-filtered-empty-state')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('registry-reset-filters-button'));
    expect(window.location.search).toBe('?tab=overview');
    expect(screen.getByText('KitchenAid Stand Mixer')).toBeInTheDocument();
    expect(screen.getByText('Espresso Machine')).toBeInTheDocument();
    expect(screen.getByText('Honeymoon Dinner Fund')).toBeInTheDocument();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('excludes sample items from live registrySummary totals unless demo runtime is active', async () => {
    const sampleItem = createMockRegistryItem({
      id: 'sample-1',
      name: 'Sample Honeymoon Fund',
      category: 'Experiences',
      price: 500,
      isSample: true,
      isMostWanted: true,
      purchased: true,
      amountContributed: 500,
      contributors: [
        createMockContributor({
          id: 'sample-contributor-1',
          name: 'Sample Guest',
          amount: 500,
          status: 'RESERVED',
        }),
      ],
    });
    const liveItem = createMockRegistryItem({
      id: 'live-1',
      name: 'Live Stand Mixer',
      category: 'Kitchen',
      price: 300,
      isSample: false,
      isMostWanted: false,
      purchased: false,
      amountContributed: 125,
      contributors: [
        createMockContributor({
          id: 'live-contributor-1',
          name: 'Real Guest',
          amount: 125,
          status: 'CONFIRMED',
        }),
      ],
    });

    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/api/registry/items')) {
        return Promise.resolve({
          ok: true,
          json: async () => [sampleItem, liveItem],
        });
      }
      if (url.includes('/api/registry/stores')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: [] }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true, data: {} }),
      });
    });

    // Live mode (default): excludes sampleItem from summary KPIs
    const liveRender = renderWithProviders(
      <main>
        <AdminRegistryPage />
      </main>
    );

    expect(await screen.findByText('Live Stand Mixer')).toBeInTheDocument();
    expect(screen.getByTestId('registry-summary-total-funded')).toHaveTextContent('$125.00');
    expect(screen.getByTestId('registry-summary-pending-holds')).toHaveTextContent('0');
    expect(screen.getByTestId('registry-summary-claimed')).toHaveTextContent('0 of 1');
    expect(screen.getByTestId('registry-summary-most-wanted')).toHaveTextContent('0');
    liveRender.unmount();

    // Demo mode: includes sampleItem in summary KPIs
    setStaticDemoRuntimeFlagForTests(true);
    renderWithProviders(
      <main>
        <AdminRegistryPage />
      </main>
    );

    expect(await screen.findByText('Live Stand Mixer')).toBeInTheDocument();
    expect(screen.getByTestId('registry-summary-total-funded')).toHaveTextContent('$625.00');
    expect(screen.getByTestId('registry-summary-pending-holds')).toHaveTextContent('1');
    expect(screen.getByTestId('registry-summary-claimed')).toHaveTextContent('1 of 2');
    expect(screen.getByTestId('registry-summary-most-wanted')).toHaveTextContent('1');
  });

  it('filters mobile registry cards by contributor name and shows filtered empty state', async () => {
    mockViewportMatchMedia(false);

    const mixerItem = createMockRegistryItem({
      id: 'item-mobile-1',
      name: 'Stand Mixer',
      category: 'Kitchen',
      price: 300,
      amountContributed: 150,
      contributors: [
        createMockContributor({
          id: 'c-m-1',
          name: 'Elena Gilbert',
          amount: 150,
          status: 'RESERVED',
        }),
      ],
    });
    const toasterItem = createMockRegistryItem({
      id: 'item-mobile-2',
      name: 'Toaster Oven',
      category: 'Appliances',
      price: 120,
      amountContributed: 0,
      contributors: [],
    });

    mockFetch.mockImplementation((url: string) => {
      if (url.includes('/api/registry/items')) {
        return Promise.resolve({
          ok: true,
          json: async () => [mixerItem, toasterItem],
        });
      }
      if (url.includes('/api/registry/stores')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: [] }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true, data: {} }),
      });
    });

    renderWithProviders(
      <main>
        <AdminRegistryPage />
      </main>
    );

    expect(await screen.findByText('Stand Mixer')).toBeInTheDocument();
    expect(screen.getByText('Toaster Oven')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('registry-search-input'), {
      target: { value: 'Elena' },
    });
    expect(screen.getByText('Stand Mixer')).toBeInTheDocument();
    expect(screen.queryByText('Toaster Oven')).not.toBeInTheDocument();
    expect(screen.getByTestId('registry-reorder-disabled-hint')).toBeInTheDocument();
  });

  it('skips mounting DragDropContext when the registry is empty', async () => {
    mockFetch.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: async () => [],
      })
    );

    renderWithProviders(<AdminRegistryPage />);

    expect(await screen.findByRole('button', { name: 'Add New Item' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Wedding registry items' })).toBeInTheDocument();
    expect(capturedDragEndHandlers).toHaveLength(0);
    expect(draggableRenderCount).toBe(0);
  });

  it('does not statically import runtime symbols from @hello-pangea/dnd in AdminRegistryClient.tsx', () => {
    const clientFilePath = path.join(
      process.cwd(),
      'src/app/admin/dashboard/registry/AdminRegistryClient.tsx'
    );
    const sourceText = fs.readFileSync(clientFilePath, 'utf8');
    const sourceFile = ts.createSourceFile(
      clientFilePath,
      sourceText,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    );
    const staticDndImports: string[] = [];

    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const specifier = node.moduleSpecifier.text;
        if (specifier === '@hello-pangea/dnd' || specifier.startsWith('@hello-pangea/dnd/')) {
          const clause = node.importClause;
          const isRuntimeImport =
            !clause ||
            (!clause.isTypeOnly &&
              (Boolean(clause.name) ||
                Boolean(clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) ||
                Boolean(
                  clause.namedBindings &&
                    ts.isNamedImports(clause.namedBindings) &&
                    clause.namedBindings.elements.some((el) => !el.isTypeOnly)
                )));
          if (isRuntimeImport) {
            staticDndImports.push(specifier);
          }
        }
      } else if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        !node.isTypeOnly
      ) {
        const specifier = node.moduleSpecifier.text;
        if (specifier === '@hello-pangea/dnd' || specifier.startsWith('@hello-pangea/dnd/')) {
          staticDndImports.push(specifier);
        }
      } else if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require' &&
        node.arguments.length === 1 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        const specifier = node.arguments[0].text;
        if (specifier === '@hello-pangea/dnd' || specifier.startsWith('@hello-pangea/dnd/')) {
          staticDndImports.push(specifier);
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
    expect(staticDndImports).toEqual([]);
  });
});
