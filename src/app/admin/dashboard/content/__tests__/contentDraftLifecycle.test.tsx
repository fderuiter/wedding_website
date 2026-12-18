import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { DEFAULT_CONFIRM_DISCARD_MESSAGE } from '@/components/ui/Dialog';
import type { ContentNodeDTO } from '@/features/content';
import { useAdminContent } from '@/hooks/admin/useAdminContent';
import ContentDashboardPage from '../ContentDashboardClient';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

jest.mock('@/hooks/admin/useAdminContent');

const mockConfirm = jest.fn<Promise<boolean>, [string]>();
const mockAddToast = jest.fn();
jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({
    confirm: mockConfirm,
    addToast: mockAddToast,
  }),
}));

const mockCaptureFocusTarget = jest.fn();
jest.mock('@/hooks/useFocusSuccessor', () => ({
  useFocusSuccessor: () => ({
    containerRef: { current: null },
    captureFocusTarget: mockCaptureFocusTarget,
  }),
}));

jest.mock('@/features/admin/apiClient', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));

interface MockPreviewProps {
  children: React.ReactNode;
  previewUrl: string;
  draftType: string;
  draftData: ContentNodeDTO[];
  entityId?: string;
  onRestore?: () => void;
}

let latestPreviewProps: Omit<MockPreviewProps, 'children'> = {
  previewUrl: '/',
  draftType: 'content',
  draftData: [],
  entityId: undefined,
  onRestore: undefined,
};

jest.mock('@/components/admin/AdminPreviewLayout', () => ({
  __esModule: true,
  default: ({
    children,
    previewUrl,
    draftType,
    draftData,
    entityId,
    onRestore,
  }: MockPreviewProps) => {
    latestPreviewProps = { previewUrl, draftType, draftData, entityId, onRestore };
    return <div data-testid="admin-preview-layout">{children}</div>;
  },
}));

const mockUseAdminContent = useAdminContent as jest.MockedFunction<typeof useAdminContent>;

function makeNode(
  overrides: Partial<ContentNodeDTO> & Pick<ContentNodeDTO, 'id' | 'type' | 'data'>
): ContentNodeDTO {
  return {
    tags: ['Homepage'],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('ContentDashboardClient draft lifecycle & preview synchronization', () => {
  const mockFetchAll = jest.fn();
  const mockCreate = jest.fn();
  const mockUpdate = jest.fn();
  const mockRemove = jest.fn();
  const mockRemoveBatch = jest.fn();
  const mockReorder = jest.fn();

  let currentNodes: ContentNodeDTO[];

  function syncHookMock() {
    mockUseAdminContent.mockReturnValue({
      data: currentNodes,
      totalCount: currentNodes.length,
      paginationMeta: null,
      isLoading: false,
      isError: false,
      error: null,
      fetchAll: mockFetchAll,
      create: mockCreate,
      update: mockUpdate,
      remove: mockRemove,
      updateBatch: jest.fn(),
      removeBatch: mockRemoveBatch,
      reorder: mockReorder,
      isReordering: false,
      toggleVisibility: jest.fn(),
      optimisticItems: [],
    } as unknown as ReturnType<typeof useAdminContent>);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockConfirm.mockResolvedValue(true);
    mockCreate.mockResolvedValue({});
    mockUpdate.mockResolvedValue({});
    mockRemove.mockResolvedValue({});
    mockRemoveBatch.mockResolvedValue({});
    mockReorder.mockResolvedValue(undefined);

    currentNodes = [
      makeNode({
        id: 'faq-1',
        type: 'FAQ',
        tags: ['Homepage', 'FAQ'],
        data: {
          question: 'When is the wedding?',
          answer: 'June 20, 2026',
          category: 'Venue',
          keywords: ['date', 'venue'],
          displayOrder: 0,
          isVisible: true,
        },
      }),
      makeNode({
        id: 'faq-2',
        type: 'FAQ',
        tags: ['Homepage', 'FAQ'],
        data: {
          question: 'What is the dress code?',
          answer: 'Cocktail attire.',
          category: 'Attire',
          keywords: ['attire'],
          displayOrder: 1,
          isVisible: true,
        },
      }),
      makeNode({
        id: 'photo-1',
        type: 'Photo',
        tags: ['Gallery'],
        data: {
          url: 'https://example.com/photo.jpg',
          title: 'Sunset Portrait',
          status: 'APPROVED',
          isVisible: true,
        },
      }),
      makeNode({
        id: 'logistics-1',
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Parking & Shuttles',
          description: 'Complimentary valet.',
        },
      }),
    ];
    syncHookMock();
  });

  it('does not mark a newly opened item dirty and resets previewUrl, entityId, and draftData on cancel, save, and restore', async () => {
    render(<ContentDashboardPage />);

    // Closed state: default previewUrl, no entityId, server nodes only
    expect(latestPreviewProps.previewUrl).toBe('/');
    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(latestPreviewProps.draftData).toHaveLength(4);

    // Open Photo item -> previewUrl switches to /photos, entityId set, clean cancel requires no confirm
    fireEvent.click(screen.getByRole('button', { name: 'Edit content: Photo' }));
    expect(latestPreviewProps.previewUrl).toBe('/photos');
    expect(latestPreviewProps.entityId).toBe('photo-1');

    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    await waitFor(() => {
      expect(screen.queryByText('Edit Content Item')).not.toBeInTheDocument();
    });
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(latestPreviewProps.previewUrl).toBe('/');
    expect(latestPreviewProps.entityId).toBeUndefined();

    // Edit FAQ item, mutate question, verify live preview sync, then confirm cancel
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit content: FAQ' })[0]);
    expect(latestPreviewProps.entityId).toBe('faq-1');
    fireEvent.change(screen.getByLabelText(/^Question$/i), {
      target: { value: 'Draft Question?' },
    });
    const draftedFaq = latestPreviewProps.draftData.find((n) => n.id === 'faq-1');
    expect((draftedFaq?.data as Record<string, unknown>).question).toBe('Draft Question?');

    // Decline cancel keeps draft open
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledWith(DEFAULT_CONFIRM_DISCARD_MESSAGE);
    });
    expect(screen.getByDisplayValue('Draft Question?')).toBeInTheDocument();

    // Confirm cancel closes editor and restores saved preview
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    await waitFor(() => {
      expect(screen.queryByDisplayValue('Draft Question?')).not.toBeInTheDocument();
    });
    expect(latestPreviewProps.entityId).toBeUndefined();
    const restoredFaq = latestPreviewProps.draftData.find((n) => n.id === 'faq-1');
    expect((restoredFaq?.data as Record<string, unknown>).question).toBe('When is the wedding?');

    // Edit Photo item and save -> closes editor, resets entityId and previewUrl
    fireEvent.click(screen.getByRole('button', { name: 'Edit content: Photo' }));
    expect(latestPreviewProps.previewUrl).toBe('/photos');
    fireEvent.change(screen.getByLabelText(/Photo Title/i), {
      target: { value: 'Updated Sunset' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledWith(
        'photo-1',
        expect.objectContaining({
          type: 'Photo',
          data: expect.objectContaining({ title: 'Updated Sunset' }),
        })
      );
    });
    expect(screen.queryByText('Edit Content Item')).not.toBeInTheDocument();
    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(latestPreviewProps.previewUrl).toBe('/');

    // Edit Photo item and trigger onRestore -> closes editor, resets draft, and calls fetchAll
    fireEvent.click(screen.getByRole('button', { name: 'Edit content: Photo' }));
    fireEvent.change(screen.getByLabelText(/Photo Title/i), {
      target: { value: 'Temporary Unsaved Photo' },
    });
    expect(latestPreviewProps.entityId).toBe('photo-1');
    expect(latestPreviewProps.previewUrl).toBe('/photos');

    act(() => {
      latestPreviewProps.onRestore?.();
    });

    expect(screen.queryByText('Edit Content Item')).not.toBeInTheDocument();
    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(latestPreviewProps.previewUrl).toBe('/');
    const photoAfterRestore = latestPreviewProps.draftData.find((n) => n.id === 'photo-1');
    expect((photoAfterRestore?.data as Record<string, unknown>).title).toBe('Sunset Portrait');
    expect(mockFetchAll).toHaveBeenCalledTimes(1);
  });

  it('reflects FAQ visibility toggles and reorder updates in preview after closing the editor', async () => {
    render(<ContentDashboardPage />);

    // Open and save faq-1 to ensure no stale draft lingers after save
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit content: FAQ' })[0]);
    fireEvent.change(screen.getByLabelText(/^Answer$/i), {
      target: { value: 'June 20, 2026 at 4 PM' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledTimes(1);
    });
    expect(latestPreviewProps.entityId).toBeUndefined();

    // Toggle FAQ visibility inline -> preview draftData reflects isVisible: false immediately
    fireEvent.click(screen.getByRole('button', { name: /Hide FAQ: When is the wedding\?/i }));
    await waitFor(() => {
      const faq1 = latestPreviewProps.draftData.find((n) => n.id === 'faq-1');
      expect((faq1?.data as Record<string, unknown>).isVisible).toBe(false);
    });

    // Move FAQ down -> preview draftData reflects new FAQ order immediately
    fireEvent.click(screen.getByRole('button', { name: /Move FAQ down: When is the wedding\?/i }));
    await waitFor(() => {
      expect(mockReorder).toHaveBeenCalledWith(['faq-2', 'faq-1']);
    });
    const previewFaqIds = latestPreviewProps.draftData
      .filter((n) => n.type === 'FAQ')
      .map((n) => n.id);
    expect(previewFaqIds).toEqual(['faq-2', 'faq-1']);
  });

  it('prompts before discarding unsaved edits on switching items, creating new content, back navigation, and logistics studio links', async () => {
    render(<ContentDashboardPage />);

    // Open faq-1 and make it dirty
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit content: FAQ' })[0]);
    fireEvent.change(screen.getByLabelText(/^Question$/i), {
      target: { value: 'Unsaved FAQ edit?' },
    });

    // 1. Decline switching to another item -> keeps dirty draft
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit content: FAQ' })[1]);
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledWith(DEFAULT_CONFIRM_DISCARD_MESSAGE);
    });
    expect(screen.getByDisplayValue('Unsaved FAQ edit?')).toBeInTheDocument();

    // Confirm switching to Logistics item -> loads Logistics item
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Edit content: Logistics' }));
    await waitFor(() => {
      expect(screen.getByDisplayValue('Parking & Shuttles')).toBeInTheDocument();
    });
    expect(latestPreviewProps.entityId).toBe('logistics-1');

    // Make Logistics item dirty
    fireEvent.change(screen.getByLabelText(/Section Title/i), {
      target: { value: 'Unsaved Logistics Title' },
    });

    // 2. Logistics studio link inside editor: decline stays, confirm navigates
    const editorLogisticsLink = screen.getByRole('link', {
      name: /Open unified Travel Advice & Logistics in Attractions Studio/i,
    });
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(editorLogisticsLink);
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(3);
    });
    expect(mockPush).not.toHaveBeenCalled();

    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(editorLogisticsLink);
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/admin/dashboard/attractions?tab=travel');
    });

    // 3. Logistics filter banner link: decline stays, confirm navigates
    mockPush.mockClear();
    fireEvent.click(screen.getByRole('tab', { name: /^Logistics \(1\)$/i }));
    const bannerLogisticsLink = screen.getByRole('link', {
      name: /Manage in Attractions Studio/i,
    });
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(bannerLogisticsLink);
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(5);
    });
    expect(mockPush).not.toHaveBeenCalled();

    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(bannerLogisticsLink);
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/admin/dashboard/attractions?tab=travel');
    });

    // 4. Back to Dashboard button: decline stays, confirm navigates
    mockPush.mockClear();
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: /Back to Dashboard/i }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(7);
    });
    expect(mockPush).not.toHaveBeenCalled();

    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: /Back to Dashboard/i }));
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/admin/dashboard');
    });

    // 5. Add New Content button: decline keeps dirty draft, confirm opens create form
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: /Add New Content/i }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(9);
    });
    expect(screen.getByDisplayValue('Unsaved Logistics Title')).toBeInTheDocument();

    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: /Add New Content/i }));
    await waitFor(() => {
      expect(screen.getByText('Add Content Item')).toBeInTheDocument();
    });
    expect(latestPreviewProps.entityId).toBeUndefined();
  });

  it('registers beforeunload protection only while the draft is dirty', async () => {
    render(<ContentDashboardPage />);

    // Clean initial state -> beforeunload is not prevented
    const cleanInitialUnload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(cleanInitialUnload);
    expect(cleanInitialUnload.defaultPrevented).toBe(false);

    // Open an item without modifying -> still clean, not prevented
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit content: FAQ' })[0]);
    const cleanOpenUnload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(cleanOpenUnload);
    expect(cleanOpenUnload.defaultPrevented).toBe(false);

    // Modify item -> dirty, beforeunload IS prevented
    fireEvent.change(screen.getByLabelText(/^Question$/i), {
      target: { value: 'Dirty Question?' },
    });
    const dirtyUnload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    // Confirm cancel -> clean again, beforeunload is no longer prevented
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    await waitFor(() => {
      expect(screen.queryByText('Edit Content Item')).not.toBeInTheDocument();
    });

    const afterCancelUnload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(afterCancelUnload);
    expect(afterCancelUnload.defaultPrevented).toBe(false);
  });

  it('resets the editor draft when deleting or bulk-deleting the currently open node', async () => {
    render(<ContentDashboardPage />);

    // Open faq-1 and edit it
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit content: FAQ' })[0]);
    fireEvent.change(screen.getByLabelText(/^Question$/i), {
      target: { value: 'Open FAQ Draft' },
    });
    expect(latestPreviewProps.entityId).toBe('faq-1');

    // Deleting a DIFFERENT node (faq-2) keeps faq-1 open in the editor
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete content: FAQ' })[1]);
    await waitFor(() => {
      expect(mockRemove).toHaveBeenCalledWith('faq-2');
    });
    expect(screen.getByDisplayValue('Open FAQ Draft')).toBeInTheDocument();
    expect(latestPreviewProps.entityId).toBe('faq-1');

    // Deleting the OPEN node (faq-1) closes the editor and clears entityId
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete content: FAQ' })[0]);
    await waitFor(() => {
      expect(mockRemove).toHaveBeenCalledWith('faq-1');
    });
    expect(screen.queryByText('Edit Content Item')).not.toBeInTheDocument();
    expect(latestPreviewProps.entityId).toBeUndefined();

    // Open photo-1 and bulk-delete it -> closes editor and resets previewUrl & entityId
    fireEvent.click(screen.getByRole('button', { name: 'Edit content: Photo' }));
    expect(latestPreviewProps.entityId).toBe('photo-1');
    expect(latestPreviewProps.previewUrl).toBe('/photos');

    fireEvent.click(screen.getByLabelText('Select Sunset Portrait'));
    fireEvent.click(screen.getByRole('button', { name: /Delete Selected \(1\)/i }));
    await waitFor(() => {
      expect(mockRemoveBatch).toHaveBeenCalledWith(['photo-1']);
    });
    expect(screen.queryByText('Edit Content Item')).not.toBeInTheDocument();
    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(latestPreviewProps.previewUrl).toBe('/');
  });
});
