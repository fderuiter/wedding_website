import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import DragDropContainer from '../components/DragDropContainer';
import SiteManagerPage from '../page';

expect.extend(toHaveNoViolations);

jest.mock('framer-motion', () => {
  const React = jest.requireActual('react');
  const motionProxy = new Proxy({}, {
    get: (_target, tag) => {
      function MotionComponent({ children, ref, ...props }: any) {
        return React.createElement(tag as string, { ref, ...props }, children);
      }
      return MotionComponent;
    },
  });
  return {
    __esModule: true,
    m: motionProxy,
    motion: motionProxy,
    LazyMotion: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
    domAnimation: {},
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  };
});

// Mock next/dynamic to load DragDropContainer synchronously in test environment
jest.mock('next/dynamic', () => {
  return {
    __esModule: true,
    default: () => {
      return function MockDynamic(props: any) {
        return <DragDropContainer {...props} />;
      };
    },
  };
});

// Mock @hello-pangea/dnd to render simply and support triggering onDragEnd
jest.mock('@hello-pangea/dnd', () => ({
  DragDropContext: ({ children, onDragEnd }: any) => (
    <div
      data-testid="drag-drop-context"
      onClick={() => onDragEnd({ destination: { index: 1 }, source: { index: 0 } })}
    >
      {children}
    </div>
  ),
  Droppable: ({ children }: any) =>
    children({
      droppableProps: { 'data-testid': 'droppable' },
      innerRef: React.createRef(),
      placeholder: <div data-testid="placeholder" />,
    }),
  Draggable: ({ children }: any) =>
    children({
      draggableProps: { 'data-testid': 'draggable' },
      dragHandleProps: {
        'data-testid': 'drag-handle',
        role: 'button',
        tabIndex: 0,
        'aria-describedby': 'dnd-instructions',
      },
      innerRef: React.createRef(),
    }),
}));

const mockFeatures = [
  { id: 'story', type: 'story', title: 'Our Story', visible: true },
  { id: 'details', type: 'details', title: 'Wedding Day Details', visible: false },
];

const mockSaveFeatures = jest.fn().mockResolvedValue(true);
const mockAddToast = jest.fn();

const useAdminFeaturesMock = jest.fn(() => ({
  features: mockFeatures,
  loading: false,
  error: null,
  isSaving: false,
  saveFeatures: mockSaveFeatures,
}));

jest.mock('@/hooks/admin/useAdminFeatures', () => ({
  useAdminFeatures: () => useAdminFeaturesMock(),
}));

jest.mock('@/components/ui/ToastProvider', () => {
  const actual = jest.requireActual('@/components/ui/ToastProvider');
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'useToast') {
        return () => ({
          addToast: mockAddToast,
          removeToast: jest.fn(),
          confirm: jest.fn().mockResolvedValue(true),
          toasts: [],
        });
      }
      return Reflect.get(target, prop, receiver);
    },
  });
});

describe('SiteManagerPage and DragDropContainer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSaveFeatures.mockResolvedValue(true);
    useAdminFeaturesMock.mockReturnValue({
      features: mockFeatures,
      loading: false,
      error: null,
      isSaving: false,
      saveFeatures: mockSaveFeatures,
    });
  });

  it('renders the site manager layout and title', () => {
    render(<SiteManagerPage />);
    expect(screen.getByText('Visual Site Manager')).toBeInTheDocument();
    expect(screen.getByText('Our Story')).toBeInTheDocument();
    expect(screen.getByText('Wedding Day Details')).toBeInTheDocument();
  });

  it('correctly isolates dragHandleProps to the drag handle and activates action buttons without conflicting drag listeners', () => {
    const parentClickSpy = jest.fn();
    const mockToggleVisibility = jest.fn();

    render(
      <div onClick={parentClickSpy}>
        <DragDropContainer
          features={mockFeatures}
          saveFeatures={mockSaveFeatures}
          toggleVisibility={mockToggleVisibility}
        />
      </div>
    );

    // Verify dragHandleProps attach to the dedicated drag handle and NOT the outer card
    const draggableCards = screen.getAllByTestId('draggable');
    const dragHandles = screen.getAllByTestId('drag-handle');
    expect(draggableCards[0]).not.toHaveAttribute('data-testid', 'drag-handle');
    expect(draggableCards[0]).not.toHaveAttribute('role', 'button');
    expect(draggableCards[0]).toContainElement(dragHandles[0]);

    // Verify the drag handle has accessible aria-label and keyboard focus ring styling
    expect(dragHandles[0]).toHaveAttribute('aria-label', 'Reorder Our Story');
    expect(dragHandles[0].className).toContain('focus:ring-2');
    expect(dragHandles[0].className).toContain('focus:ring-primary');

    const visibleBtn = screen.getByRole('button', { name: 'Our Story: Visible' });
    const hiddenBtn = screen.getByRole('button', { name: 'Wedding Day Details: Hidden' });
    expect(visibleBtn).toHaveAttribute('aria-pressed', 'true');
    expect(visibleBtn.querySelector('svg[aria-hidden="true"]')).toBeInTheDocument();
    expect(hiddenBtn).toHaveAttribute('aria-pressed', 'false');
    expect(hiddenBtn.querySelector('svg[aria-hidden="true"]')).toBeNull();

    fireEvent.click(visibleBtn);

    // parent onClick spy should NOT have been called due to e.stopPropagation()
    expect(parentClickSpy).not.toHaveBeenCalled();
    // But toggleVisibility should have been called
    expect(mockToggleVisibility).toHaveBeenCalledWith('story');
  });

  it('falls back to feature identifier for drag handle aria-label when title is missing', () => {
    render(
      <DragDropContainer
        features={[
          { id: 'custom-feature-1', type: 'custom', title: '', visible: true },
        ]}
        saveFeatures={mockSaveFeatures}
        toggleVisibility={jest.fn()}
      />
    );

    const dragHandle = screen.getByTestId('drag-handle');
    expect(dragHandle).toHaveAttribute('aria-label', 'Reorder custom-feature-1');
  });

  it('passes axe accessibility audit without nested button violations', async () => {
    const { container } = render(
      <DragDropContainer
        features={mockFeatures}
        saveFeatures={mockSaveFeatures}
        toggleVisibility={jest.fn()}
      />
    );

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('fires sequence mutation payload immediately when a drop action completes and announces after resolution', async () => {
    let resolveSave!: (value: unknown) => void;
    mockSaveFeatures.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveSave = resolve;
      })
    );

    render(<SiteManagerPage />);

    // Clicking the drag drop context triggers the mock onDragEnd callback (from index 0 to 1)
    const context = screen.getByTestId('drag-drop-context');
    fireEvent.click(context);

    // Assert saveFeatures was called with the reordered array
    expect(mockSaveFeatures).toHaveBeenCalledWith([
      { id: 'details', type: 'details', title: 'Wedding Day Details', visible: false },
      { id: 'story', type: 'story', title: 'Our Story', visible: true },
    ]);

    // Announcement must not appear before saveFeatures resolves
    const liveRegion = screen.getByRole('status');
    expect(liveRegion).toHaveTextContent('');

    resolveSave(true);

    await waitFor(() => {
      expect(liveRegion).toHaveTextContent('Moved Our Story to position 2 of 2');
    });
  });

  it('disables Move Up on the first item and Move Down on the last item', () => {
    render(<SiteManagerPage />);

    const moveUpStoryBtn = screen.getByRole('button', { name: 'Move Our Story up' });
    const moveDownStoryBtn = screen.getByRole('button', { name: 'Move Our Story down' });

    const moveUpDetailsBtn = screen.getByRole('button', { name: 'Move Wedding Day Details up' });
    const moveDownDetailsBtn = screen.getByRole('button', { name: 'Move Wedding Day Details down' });

    expect(moveUpStoryBtn).toBeDisabled();
    expect(moveDownStoryBtn).not.toBeDisabled();

    expect(moveUpDetailsBtn).not.toBeDisabled();
    expect(moveDownDetailsBtn).toBeDisabled();
  });

  it('reorders features and announces position updates via ARIA live region after Move Down resolves', async () => {
    let resolveSave!: (value: unknown) => void;
    mockSaveFeatures.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveSave = resolve;
      })
    );

    render(<SiteManagerPage />);

    const moveDownStoryBtn = screen.getByRole('button', { name: 'Move Our Story down' });
    fireEvent.click(moveDownStoryBtn);

    expect(mockSaveFeatures).toHaveBeenCalledWith([
      { id: 'details', type: 'details', title: 'Wedding Day Details', visible: false },
      { id: 'story', type: 'story', title: 'Our Story', visible: true },
    ]);

    const liveRegion = screen.getByRole('status');
    expect(liveRegion).toHaveTextContent('');

    resolveSave(true);

    await waitFor(() => {
      expect(liveRegion).toHaveTextContent('Moved Our Story down to position 2 of 2');
    });
  });

  it('reorders features and announces position updates via ARIA live region after Move Up resolves', async () => {
    let resolveSave!: (value: unknown) => void;
    mockSaveFeatures.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveSave = resolve;
      })
    );

    render(<SiteManagerPage />);

    const moveUpDetailsBtn = screen.getByRole('button', { name: 'Move Wedding Day Details up' });
    fireEvent.click(moveUpDetailsBtn);

    expect(mockSaveFeatures).toHaveBeenCalledWith([
      { id: 'details', type: 'details', title: 'Wedding Day Details', visible: false },
      { id: 'story', type: 'story', title: 'Our Story', visible: true },
    ]);

    const liveRegion = screen.getByRole('status');
    expect(liveRegion).toHaveTextContent('');

    resolveSave(true);

    await waitFor(() => {
      expect(liveRegion).toHaveTextContent('Moved Wedding Day Details up to position 1 of 2');
    });
  });

  it('does not render Delete button for standard built-in sections', () => {
    render(<SiteManagerPage />);
    expect(screen.queryByRole('button', { name: /Delete/i })).not.toBeInTheDocument();
  });

  it('renders Delete button for custom sections and opens confirmation modal on click', () => {
    useAdminFeaturesMock.mockReturnValue({
      features: [
        { id: 'story', type: 'story', title: 'Our Story', visible: true },
        { id: 'custom-1', type: 'custom', title: 'Health & Safety', visible: true },
      ],
      loading: false,
      error: null,
      isSaving: false,
      saveFeatures: mockSaveFeatures,
    });

    render(<SiteManagerPage />);

    const deleteBtn = screen.getByRole('button', { name: 'Delete Health & Safety' });
    expect(deleteBtn).toBeInTheDocument();

    fireEvent.click(deleteBtn);

    expect(screen.getByRole('heading', { name: 'Delete Custom Section' })).toBeInTheDocument();
    expect(
      screen.getByText(/Are you sure you want to delete the section "Health & Safety"?/)
    ).toBeInTheDocument();
  });

  it('cancels deletion when Cancel button in confirmation modal is clicked', () => {
    useAdminFeaturesMock.mockReturnValue({
      features: [
        { id: 'story', type: 'story', title: 'Our Story', visible: true },
        { id: 'custom-1', type: 'custom', title: 'Health & Safety', visible: true },
      ],
      loading: false,
      error: null,
      isSaving: false,
      saveFeatures: mockSaveFeatures,
    });

    render(<SiteManagerPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Health & Safety' }));

    const cancelBtn = screen.getByRole('button', { name: 'Cancel' });
    fireEvent.click(cancelBtn);

    expect(screen.queryByRole('heading', { name: 'Delete Custom Section' })).not.toBeInTheDocument();
    expect(mockSaveFeatures).not.toHaveBeenCalled();
  });

  it('confirms deletion when Delete button in modal is clicked and displays toast', async () => {
    useAdminFeaturesMock.mockReturnValue({
      features: [
        { id: 'story', type: 'story', title: 'Our Story', visible: true },
        { id: 'custom-1', type: 'custom', title: 'Health & Safety', visible: true },
      ],
      loading: false,
      error: null,
      isSaving: false,
      saveFeatures: mockSaveFeatures,
    });

    render(<SiteManagerPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Health & Safety' }));

    const modalDeleteBtn = screen.getByRole('button', { name: 'Delete' });
    fireEvent.click(modalDeleteBtn);

    expect(mockSaveFeatures).toHaveBeenCalledWith([
      { id: 'story', type: 'story', title: 'Our Story', visible: true },
    ]);
    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith('Section deleted', 'success');
    });
  });

  it('stops propagation on Delete button click to prevent drag triggers', () => {
    const parentClickSpy = jest.fn();
    const mockOnDeleteSection = jest.fn();

    const customFeatures = [
      { id: 'custom-1', type: 'custom', title: 'Health & Safety', visible: true },
    ];

    render(
      <div onClick={parentClickSpy}>
        <DragDropContainer
          features={customFeatures}
          saveFeatures={mockSaveFeatures}
          toggleVisibility={jest.fn()}
          onDeleteSection={mockOnDeleteSection}
        />
      </div>
    );

    const deleteBtn = screen.getByRole('button', { name: 'Delete Health & Safety' });
    fireEvent.click(deleteBtn);

    expect(parentClickSpy).not.toHaveBeenCalled();
    expect(mockOnDeleteSection).toHaveBeenCalledWith('custom-1');
  });

  it('does not attach drag handle props to the outer card container', () => {
    render(<SiteManagerPage />);

    const draggableCards = screen.getAllByTestId('draggable');
    expect(draggableCards.length).toBe(2);

    draggableCards.forEach((card) => {
      // Outer card should not receive drag handle attributes
      expect(card).not.toHaveAttribute('data-testid', 'drag-handle');
      expect(card).not.toHaveAttribute('aria-describedby', 'dnd-instructions');
      expect(card.tagName).not.toBe('BUTTON');
      expect(card).not.toHaveAttribute('role', 'button');
      expect(card).not.toHaveAttribute('tabIndex');
    });
  });

  it('attaches drag handle props and keyboard focus to the dedicated handle element', () => {
    render(<SiteManagerPage />);

    const handles = screen.getAllByTestId('drag-handle');
    expect(handles.length).toBe(2);

    const firstHandle = screen.getByLabelText('Reorder Our Story');
    expect(firstHandle).toBeInTheDocument();
    expect(firstHandle).toHaveAttribute('data-testid', 'drag-handle');
    expect(firstHandle).toHaveAttribute('role', 'button');
    expect(firstHandle).toHaveAttribute('tabIndex', '0');
    expect(firstHandle).toHaveAttribute('aria-describedby', 'dnd-instructions');
    expect(firstHandle).toHaveClass('cursor-grab');

    // Verify keyboard focus
    firstHandle.focus();
    expect(firstHandle).toHaveFocus();

    const secondHandle = screen.getByLabelText('Reorder Wedding Day Details');
    expect(secondHandle).toBeInTheDocument();
    expect(secondHandle).toHaveAttribute('data-testid', 'drag-handle');
  });

  it('falls back to feature.id in drag handle aria-label when title is empty', () => {
    const untitledFeatures = [
      { id: 'custom-unnamed', type: 'custom', title: '', visible: true },
    ];

    render(
      <DragDropContainer
        features={untitledFeatures}
        saveFeatures={mockSaveFeatures}
        toggleVisibility={jest.fn()}
      />
    );

    const fallbackHandle = screen.getByLabelText('Reorder custom-unnamed');
    expect(fallbackHandle).toBeInTheDocument();
    expect(fallbackHandle).toHaveAttribute('data-testid', 'drag-handle');
    fallbackHandle.focus();
    expect(fallbackHandle).toHaveFocus();
  });

  it('suppresses false status announcements when button or drag-and-drop reorders reject', async () => {
    mockSaveFeatures
      .mockRejectedValueOnce(new Error('Network error'))
      .mockRejectedValueOnce(new Error('Network error'));

    render(<SiteManagerPage />);

    const liveRegion = screen.getByRole('status');

    fireEvent.click(screen.getByRole('button', { name: 'Move Our Story down' }));
    await waitFor(() => {
      expect(mockSaveFeatures).toHaveBeenCalledTimes(1);
    });
    expect(liveRegion).toHaveTextContent('');
    expect(mockAddToast).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('drag-drop-context'));
    await waitFor(() => {
      expect(mockSaveFeatures).toHaveBeenCalledTimes(2);
    });
    expect(liveRegion).toHaveTextContent('');
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('ignores stale out-of-order reorder responses so newer status announcements are not overwritten', async () => {
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;

    mockSaveFeatures
      .mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveFirst = resolve;
        })
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveSecond = resolve;
        })
      );

    render(<SiteManagerPage />);

    const liveRegion = screen.getByRole('status');

    // First request: Move Our Story down
    fireEvent.click(screen.getByRole('button', { name: 'Move Our Story down' }));
    // Second request before first settles: Move Wedding Day Details up
    fireEvent.click(screen.getByRole('button', { name: 'Move Wedding Day Details up' }));

    expect(mockSaveFeatures).toHaveBeenCalledTimes(2);
    expect(liveRegion).toHaveTextContent('');

    // Second request resolves first
    resolveSecond(true);
    await waitFor(() => {
      expect(liveRegion).toHaveTextContent('Moved Wedding Day Details up to position 1 of 2');
    });

    // First (stale) request resolves later and must not overwrite the newer status
    resolveFirst(true);
    await waitFor(() => {
      expect(liveRegion).toHaveTextContent('Moved Wedding Day Details up to position 1 of 2');
    });
  });

  it('preserves custom section draft and disables Save Section while pending or on save failure', async () => {
    let rejectSave!: (reason?: unknown) => void;
    mockSaveFeatures.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        rejectSave = reject;
      })
    );

    render(<SiteManagerPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Add Custom Section' }));

    const titleInput = screen.getByPlaceholderText('e.g. Health & Safety');
    const contentInput = screen.getByPlaceholderText(/Add your content here/i);

    fireEvent.change(titleInput, { target: { value: 'Dress Code' } });
    fireEvent.change(contentInput, { target: { value: 'Black tie optional.' } });

    const saveBtn = screen.getByRole('button', { name: 'Save Section' });
    fireEvent.click(saveBtn);

    // Button should be disabled while save is in flight and prevent double submission
    expect(saveBtn).toBeDisabled();
    fireEvent.click(saveBtn);
    expect(mockSaveFeatures).toHaveBeenCalledTimes(1);

    // Reject save -> modal stays open, draft preserved, no success or duplicate error toast
    rejectSave(new Error('Server error'));

    await waitFor(() => {
      expect(saveBtn).not.toBeDisabled();
    });
    expect(screen.getByRole('heading', { name: 'Add Custom Section' })).toBeInTheDocument();
    expect(titleInput).toHaveValue('Dress Code');
    expect(contentInput).toHaveValue('Black tie optional.');
    expect(mockAddToast).not.toHaveBeenCalled();

    // Retry succeeds -> modal closes, draft clears, and success toast displays
    mockSaveFeatures.mockResolvedValueOnce(true);
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Add Custom Section' })).not.toBeInTheDocument();
      expect(mockAddToast).toHaveBeenCalledWith('Section added', 'success');
    });

    // Reopening modal starts with empty draft inputs
    fireEvent.click(screen.getByRole('button', { name: 'Add Custom Section' }));
    expect(screen.getByPlaceholderText('e.g. Health & Safety')).toHaveValue('');
    expect(screen.getByPlaceholderText(/Add your content here/i)).toHaveValue('');
  });

  it('skips discard confirmation when closing a clean custom section modal and prompts when dirty', async () => {
    render(<SiteManagerPage />);

    // Open clean modal and click Cancel -> closes immediately without confirmation
    fireEvent.click(screen.getByRole('button', { name: 'Add Custom Section' }));
    expect(screen.getByRole('heading', { name: 'Add Custom Section' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Add Custom Section' })).not.toBeInTheDocument();

    // Reopen, enter draft content, click Cancel -> confirmation alertdialog appears
    fireEvent.click(screen.getByRole('button', { name: 'Add Custom Section' }));
    const titleInput = screen.getByPlaceholderText('e.g. Health & Safety');
    fireEvent.change(titleInput, { target: { value: 'Unsaved Draft' } });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const confirmDialog = await screen.findByRole('alertdialog');
    expect(screen.getByRole('heading', { name: 'Add Custom Section' })).toBeInTheDocument();

    // Dismissing confirmation keeps modal open with draft intact
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('heading', { name: 'Add Custom Section' })).toBeInTheDocument();
    expect(titleInput).toHaveValue('Unsaved Draft');

    // Confirming discard closes modal and clears draft
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const secondConfirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(secondConfirm).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Add Custom Section' })).not.toBeInTheDocument();
    });

    // Reopening modal confirms draft was cleared
    fireEvent.click(screen.getByRole('button', { name: 'Add Custom Section' }));
    expect(screen.getByPlaceholderText('e.g. Health & Safety')).toHaveValue('');
  });

  it('handles rejected visibility toggles without success or duplicate error toasts', async () => {
    mockSaveFeatures.mockRejectedValueOnce(new Error('Toggle failed'));

    render(<SiteManagerPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Our Story: Visible' }));

    await waitFor(() => {
      expect(mockSaveFeatures).toHaveBeenCalledWith([
        { id: 'story', type: 'story', title: 'Our Story', visible: false },
        { id: 'details', type: 'details', title: 'Wedding Day Details', visible: false },
      ]);
    });
    expect(mockAddToast).not.toHaveBeenCalled();
  });

  it('keeps delete confirmation modal open and disables Delete button while pending or on rejection', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    mockSaveFeatures.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        rejectDelete = reject;
      })
    );

    useAdminFeaturesMock.mockReturnValue({
      features: [
        { id: 'story', type: 'story', title: 'Our Story', visible: true },
        { id: 'custom-1', type: 'custom', title: 'Health & Safety', visible: true },
      ],
      loading: false,
      error: null,
      isSaving: false,
      saveFeatures: mockSaveFeatures,
    });

    render(<SiteManagerPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Health & Safety' }));
    const modalDeleteBtn = screen.getByRole('button', { name: 'Delete' });

    fireEvent.click(modalDeleteBtn);
    expect(modalDeleteBtn).toBeDisabled();
    fireEvent.click(modalDeleteBtn);
    expect(mockSaveFeatures).toHaveBeenCalledTimes(1);

    rejectDelete(new Error('Delete failed'));

    await waitFor(() => {
      expect(modalDeleteBtn).not.toBeDisabled();
    });
    expect(screen.getByRole('heading', { name: 'Delete Custom Section' })).toBeInTheDocument();
    expect(mockAddToast).not.toHaveBeenCalled();
  });
});
