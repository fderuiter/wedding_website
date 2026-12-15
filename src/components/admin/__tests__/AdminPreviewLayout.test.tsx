import { useState } from 'react';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import AdminPreviewLayout from '../AdminPreviewLayout';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { apiClient } from '@/features/admin';

expect.extend(toHaveNoViolations);

jest.mock('@/features/admin', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

const mockApiGet = apiClient.get as jest.Mock;
const mockApiPost = apiClient.post as jest.Mock;

function MockStudioEditor({ initialLabel = 'Initial Headline' }: { initialLabel?: string }) {
  const [localTitle, setLocalTitle] = useState(initialLabel);
  const [localNotes, setLocalNotes] = useState('');

  return (
    <div>
      <label htmlFor="studio-title-input">Studio Title</label>
      <input
        id="studio-title-input"
        type="text"
        value={localTitle}
        onChange={(e) => setLocalTitle(e.target.value)}
      />
      <label htmlFor="studio-notes-input">Unsaved Studio Notes</label>
      <textarea
        id="studio-notes-input"
        value={localNotes}
        onChange={(e) => setLocalNotes(e.target.value)}
      />
    </div>
  );
}

describe('AdminPreviewLayout studio draft preservation & accessibility', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockApiGet.mockResolvedValue([
      {
        id: 'ver-1',
        createdAt: '2026-08-01T12:00:00.000Z',
        author: 'Admin',
        data: { title: 'Saved Snapshot v1' },
      },
    ]);
    mockApiPost.mockResolvedValue({ success: true });
  });

  it('keeps active studio editors mounted across Version History toggles with hidden and aria-hidden panes', async () => {
    const { container } = render(
      <ToastProvider>
        <AdminPreviewLayout
          previewUrl="/things-to-do"
          draftType="attractions"
          draftData={{ title: 'Draft' }}
          entityId="attr-1"
        >
          <MockStudioEditor />
        </AdminPreviewLayout>
      </ToastProvider>
    );

    const titleInput = screen.getByLabelText('Studio Title');
    const notesInput = screen.getByLabelText('Unsaved Studio Notes');

    fireEvent.change(titleInput, { target: { value: 'Edited Unsaved Attraction' } });
    fireEvent.change(notesInput, { target: { value: 'Keep these studio edits across history toggle' } });

    const editorPane = screen.getByTestId('studio-editor-pane');
    const historyPane = screen.getByTestId('studio-history-pane');

    expect(editorPane).not.toHaveAttribute('hidden');
    expect(editorPane).toHaveAttribute('aria-hidden', 'false');
    expect(historyPane).toHaveAttribute('hidden');
    expect(historyPane).toHaveAttribute('aria-hidden', 'true');

    // Open Version History
    fireEvent.click(screen.getByRole('button', { name: 'Version History' }));

    await waitFor(() => {
      expect(mockApiGet).toHaveBeenCalledWith(
        '/api/admin/versions?entityType=Attraction&entityId=attr-1'
      );
      expect(screen.getByText('By Admin')).toBeInTheDocument();
    });

    // Editor pane stays mounted in DOM but is hidden from layout & assistive tech
    expect(editorPane).toHaveAttribute('hidden');
    expect(editorPane).toHaveAttribute('aria-hidden', 'true');
    expect(historyPane).not.toHaveAttribute('hidden');
    expect(historyPane).toHaveAttribute('aria-hidden', 'false');
    expect(titleInput).toBeInTheDocument();

    const axeResultsHistoryOpen = await axe(container);
    expect(axeResultsHistoryOpen).toHaveNoViolations();

    // Close Version History and verify unsaved edits remain intact on the same mounted input nodes
    fireEvent.click(screen.getByRole('button', { name: 'Hide History' }));

    expect(editorPane).not.toHaveAttribute('hidden');
    expect(editorPane).toHaveAttribute('aria-hidden', 'false');
    expect(historyPane).toHaveAttribute('hidden');
    expect(historyPane).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByLabelText('Studio Title')).toBe(titleInput);
    expect(titleInput).toHaveValue('Edited Unsaved Attraction');
    expect(notesInput).toHaveValue('Keep these studio edits across history toggle');

    const axeResultsHistoryClosed = await axe(container);
    expect(axeResultsHistoryClosed).toHaveNoViolations();
  });

  it('confirms via ToastProvider.confirm before restoring an earlier snapshot and invokes onRestore', async () => {
    const onRestore = jest.fn();

    render(
      <ToastProvider>
        <AdminPreviewLayout
          previewUrl="/wedding-party"
          draftType="wedding-party"
          draftData={[]}
          entityId="member-1"
          onRestore={onRestore}
        >
          <MockStudioEditor />
        </AdminPreviewLayout>
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Version History' }));
    const restoreBtn = await screen.findByRole('button', { name: 'Restore' });

    // Cancel restore first
    fireEvent.click(restoreBtn);
    const cancelDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(cancelDialog).getByRole('button', { name: 'Cancel' }));
    expect(mockApiPost).not.toHaveBeenCalled();
    expect(onRestore).not.toHaveBeenCalled();

    // Confirm restore
    fireEvent.click(restoreBtn);
    const confirmDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith('/api/admin/versions/ver-1/restore');
      expect(onRestore).toHaveBeenCalledTimes(1);
    });
  });

  it('toggles live preview iframe container between Desktop and Mobile (375px) viewports and passes axe', async () => {
    const { container } = render(
      <ToastProvider>
        <AdminPreviewLayout
          previewUrl="/"
          draftType="config"
          draftData={{ heroTitle: 'Alex & Sam' }}
        >
          <MockStudioEditor />
        </AdminPreviewLayout>
      </ToastProvider>
    );

    const viewportGroup = screen.getByRole('group', { name: 'Preview viewport' });
    const desktopBtn = within(viewportGroup).getByRole('button', { name: 'Desktop' });
    const mobileBtn = within(viewportGroup).getByRole('button', { name: 'Mobile (375px)' });
    const viewportContainer = screen.getByTestId('admin-preview-viewport');

    expect(desktopBtn).toHaveAttribute('aria-pressed', 'true');
    expect(mobileBtn).toHaveAttribute('aria-pressed', 'false');
    expect(viewportContainer).toHaveAttribute('data-viewport', 'desktop');

    fireEvent.click(mobileBtn);

    expect(mobileBtn).toHaveAttribute('aria-pressed', 'true');
    expect(desktopBtn).toHaveAttribute('aria-pressed', 'false');
    expect(viewportContainer).toHaveAttribute('data-viewport', 'mobile');
    expect(viewportContainer).toHaveStyle({ width: '375px' });

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();

    fireEvent.click(desktopBtn);
    expect(viewportContainer).toHaveAttribute('data-viewport', 'desktop');

    // Keyboard arrow navigation across viewport toggles
    desktopBtn.focus();
    fireEvent.keyDown(desktopBtn, { key: 'ArrowRight' });
    expect(mobileBtn).toHaveFocus();
    expect(mobileBtn).toHaveAttribute('aria-pressed', 'true');
    expect(viewportContainer).toHaveAttribute('data-viewport', 'mobile');

    fireEvent.keyDown(mobileBtn, { key: 'Home' });
    expect(desktopBtn).toHaveFocus();
    expect(desktopBtn).toHaveAttribute('aria-pressed', 'true');
    expect(viewportContainer).toHaveAttribute('data-viewport', 'desktop');

    fireEvent.keyDown(desktopBtn, { key: 'End' });
    expect(mobileBtn).toHaveFocus();
    expect(viewportContainer).toHaveAttribute('data-viewport', 'mobile');
  });

  it('inserts ?preview=true before hash fragments, scopes postMessage to window.location.origin, and switches mobile Editor / Live Preview tabs cleanly', async () => {
    const postMessageSpy = jest.fn();

    const { container, rerender } = render(
      <ToastProvider>
        <AdminPreviewLayout
          previewUrl="/#schedule"
          draftType="content"
          draftData={[{ id: 's1', type: 'Schedule', data: { title: 'Ceremony' } }]}
          entityId="s1"
        >
          <MockStudioEditor />
        </AdminPreviewLayout>
      </ToastProvider>
    );

    const iframe = screen.getByTitle('Live Preview') as HTMLIFrameElement;
    expect(iframe.getAttribute('src')).toBe('/?preview=true#schedule');

    const originalContentWindowDesc = Object.getOwnPropertyDescriptor(iframe, 'contentWindow');
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { postMessage: postMessageSpy },
    });

    fireEvent.load(iframe);
    expect(postMessageSpy).toHaveBeenCalledWith(
      {
        type: 'DRAFT_UPDATE',
        draftType: 'content',
        draftData: [{ id: 's1', type: 'Schedule', data: { title: 'Ceremony' } }],
      },
      window.location.origin
    );
    expect(postMessageSpy).not.toHaveBeenCalledWith(expect.anything(), '*');

    if (originalContentWindowDesc) {
      Object.defineProperty(iframe, 'contentWindow', originalContentWindowDesc);
    } else {
      delete (iframe as { contentWindow?: unknown }).contentWindow;
    }

    // Mobile tab controls switch between Editor and Live Preview panes
    const mobileTabs = screen.getByTestId('studio-mobile-tabs');
    const editorTab = within(mobileTabs).getByTestId('studio-mobile-tab-editor');
    const previewTab = within(mobileTabs).getByTestId('studio-mobile-tab-preview');
    const leftPane = screen.getByTestId('studio-left-pane');
    const rightPane = screen.getByTestId('studio-right-pane');

    expect(editorTab).toHaveAttribute('aria-selected', 'true');
    expect(previewTab).toHaveAttribute('aria-selected', 'false');
    expect(leftPane).toHaveAttribute('data-scroll-region', '');
    expect(leftPane).toHaveClass('w-full', 'md:w-1/2');
    expect(rightPane).toHaveClass('hidden', 'md:flex');

    fireEvent.click(previewTab);
    expect(previewTab).toHaveAttribute('aria-selected', 'true');
    expect(editorTab).toHaveAttribute('aria-selected', 'false');
    expect(leftPane).toHaveClass('hidden', 'md:flex');
    expect(rightPane).toHaveClass('flex', 'w-full', 'md:w-1/2');

    // Also verify /photos preview URL without hash
    rerender(
      <ToastProvider>
        <AdminPreviewLayout
          previewUrl="/photos"
          draftType="content"
          draftData={[]}
        >
          <MockStudioEditor />
        </AdminPreviewLayout>
      </ToastProvider>
    );
    expect((screen.getByTitle('Live Preview') as HTMLIFrameElement).getAttribute('src')).toBe(
      '/photos?preview=true'
    );

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();
  });

  it('prefixes Live Preview iframe URLs with NEXT_PUBLIC_BASE_PATH when deployed under a subpath', () => {
    const previousBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';

    try {
      const { rerender } = render(
        <ToastProvider>
          <AdminPreviewLayout
            previewUrl="/#schedule"
            draftType="content"
            draftData={[]}
          >
            <MockStudioEditor />
          </AdminPreviewLayout>
        </ToastProvider>
      );

      expect((screen.getByTitle('Live Preview') as HTMLIFrameElement).getAttribute('src')).toBe(
        '/wedding_website/demo/?preview=true#schedule'
      );

      rerender(
        <ToastProvider>
          <AdminPreviewLayout
            previewUrl="/photos"
            draftType="content"
            draftData={[]}
          >
            <MockStudioEditor />
          </AdminPreviewLayout>
        </ToastProvider>
      );

      expect((screen.getByTitle('Live Preview') as HTMLIFrameElement).getAttribute('src')).toBe(
        '/wedding_website/demo/photos?preview=true'
      );
    } finally {
      if (previousBasePath === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = previousBasePath;
      }
    }
  });

  it('fetches section snapshots with includeData=true when entityId is unset, merges single-record snapshots into live arrays, omits deleted snapshots, and clears stale state on mode switch', async () => {
    const postMessageSpy = jest.fn();
    const liveAttractions = [
      { id: 'attr-1', name: 'Live Cafe', category: 'Food' },
      { id: 'attr-2', name: 'Live Park', category: 'Nature' },
    ];

    mockApiGet.mockResolvedValueOnce({
      items: [
        {
          id: 'ver-update',
          entityId: 'attr-1',
          entityType: 'Attraction',
          createdAt: '2026-08-02T12:00:00.000Z',
          author: 'Admin',
          summaryLabel: 'Historic Cafe',
          data: { id: 'attr-1', name: 'Historic Cafe', category: 'Food' },
        },
        {
          id: 'ver-delete',
          entityId: 'attr-2',
          entityType: 'Attraction',
          createdAt: '2026-08-01T12:00:00.000Z',
          author: 'Admin',
          summaryLabel: 'Live Park',
          data: { deleted: true, previous: { id: 'attr-2', name: 'Live Park' } },
        },
      ],
    });

    const { rerender } = render(
      <ToastProvider>
        <AdminPreviewLayout
          previewUrl="/things-to-do"
          draftType="attractions"
          draftData={liveAttractions}
        >
          <MockStudioEditor />
        </AdminPreviewLayout>
      </ToastProvider>
    );

    const iframe = screen.getByTitle('Live Preview') as HTMLIFrameElement;
    const originalContentWindowDesc = Object.getOwnPropertyDescriptor(iframe, 'contentWindow');
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { postMessage: postMessageSpy },
    });

    try {
      fireEvent.click(screen.getByRole('button', { name: 'Version History' }));

      await waitFor(() => {
        expect(mockApiGet).toHaveBeenCalledWith(
          '/api/admin/versions?entityType=Attraction&includeData=true'
        );
        expect(screen.getByText('Historic Cafe')).toBeInTheDocument();
      });

      // Click Preview on the single-record update snapshot card — should post merged array, not raw object
      const updateCard = screen.getByText('Historic Cafe').closest('article') as HTMLElement;
      fireEvent.click(within(updateCard).getByRole('button', { name: 'Preview' }));
      await waitFor(() => {
        expect(postMessageSpy).toHaveBeenLastCalledWith(
          {
            type: 'DRAFT_UPDATE',
            draftType: 'attractions',
            draftData: [
              { id: 'attr-1', name: 'Historic Cafe', category: 'Food' },
              { id: 'attr-2', name: 'Live Park', category: 'Nature' },
            ],
          },
          window.location.origin
        );
      });

      // Click Preview on the deleted snapshot card — should omit attr-2 from the merged array
      const deleteCard = screen.getByText('Live Park').closest('article') as HTMLElement;
      fireEvent.click(within(deleteCard).getByRole('button', { name: 'Preview' }));
      await waitFor(() => {
        expect(postMessageSpy).toHaveBeenLastCalledWith(
          {
            type: 'DRAFT_UPDATE',
            draftType: 'attractions',
            draftData: [{ id: 'attr-1', name: 'Live Cafe', category: 'Food' }],
          },
          window.location.origin
        );
      });

      // Switch to editing attr-1 — stale preview state should be cleared and entity-scoped fetch triggered
      mockApiGet.mockResolvedValueOnce([]);
      rerender(
        <ToastProvider>
          <AdminPreviewLayout
            previewUrl="/things-to-do"
            draftType="attractions"
            draftData={liveAttractions}
            entityId="attr-1"
          >
            <MockStudioEditor />
          </AdminPreviewLayout>
        </ToastProvider>
      );

      await waitFor(() => {
        expect(mockApiGet).toHaveBeenCalledWith(
          '/api/admin/versions?entityType=Attraction&entityId=attr-1'
        );
        expect(postMessageSpy).toHaveBeenLastCalledWith(
          {
            type: 'DRAFT_UPDATE',
            draftType: 'attractions',
            draftData: liveAttractions,
          },
          window.location.origin
        );
      });
    } finally {
      if (originalContentWindowDesc) {
        Object.defineProperty(iframe, 'contentWindow', originalContentWindowDesc);
      } else {
        delete (iframe as { contentWindow?: unknown }).contentWindow;
      }
    }
  });

  it('constrains the split-pane studio container height using --header-h and --sticky-bottom-extra instead of h-screen', () => {
    render(
      <ToastProvider>
        <AdminPreviewLayout
          previewUrl="/"
          draftType="config"
          draftData={{ heroTitle: 'Alex & Sam' }}
        >
          <MockStudioEditor />
        </AdminPreviewLayout>
      </ToastProvider>
    );

    const splitPane = screen.getByTestId('studio-split-pane');
    expect(splitPane).not.toHaveClass('h-screen');
    expect(splitPane.style.height).toBe(
      'max(20rem, calc(100dvh - var(--header-h, 64px) - var(--sticky-bottom-extra, 0px)))'
    );
  });

  it('switches preview iframe between Homepage and Interactive 3D via mouse and keyboard and passes axe', async () => {
    const onRouteChange = jest.fn();
    const { container } = render(
      <ToastProvider>
        <AdminPreviewLayout
          previewUrl="/"
          previewRoutes={[
            { id: 'homepage', label: 'Homepage', url: '/' },
            { id: 'interactive-3d', label: 'Interactive 3D', url: '/heart' },
          ]}
          onPreviewRouteChange={onRouteChange}
          draftType="config"
          draftData={{ themePreset: 'classic' }}
        >
          <MockStudioEditor />
        </AdminPreviewLayout>
      </ToastProvider>
    );

    const routeGroup = screen.getByRole('group', { name: 'Preview route' });
    const homeBtn = within(routeGroup).getByRole('button', { name: 'Homepage' });
    const heartBtn = within(routeGroup).getByRole('button', { name: 'Interactive 3D' });
    const iframe = screen.getByTitle('Live Preview') as HTMLIFrameElement;

    expect(homeBtn).toHaveAttribute('aria-pressed', 'true');
    expect(heartBtn).toHaveAttribute('aria-pressed', 'false');
    expect(iframe.getAttribute('src')).toBe('/?preview=true');

    // Click Interactive 3D
    fireEvent.click(heartBtn);
    expect(heartBtn).toHaveAttribute('aria-pressed', 'true');
    expect(homeBtn).toHaveAttribute('aria-pressed', 'false');
    expect(onRouteChange).toHaveBeenCalledWith('/heart');
    expect(iframe.getAttribute('src')).toBe('/heart?preview=true');

    // Keyboard navigation back to Homepage
    heartBtn.focus();
    fireEvent.keyDown(heartBtn, { key: 'ArrowLeft' });
    expect(homeBtn).toHaveFocus();
    expect(homeBtn).toHaveAttribute('aria-pressed', 'true');
    expect(iframe.getAttribute('src')).toBe('/?preview=true');

    // End key navigates to Interactive 3D
    fireEvent.keyDown(homeBtn, { key: 'End' });
    expect(heartBtn).toHaveFocus();
    expect(iframe.getAttribute('src')).toBe('/heart?preview=true');

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();
  });

  it('shows an accessible notice instead of a broken iframe when Interactive 3D is disabled', async () => {
    const onEnable = jest.fn();
    const { container } = render(
      <ToastProvider>
        <AdminPreviewLayout
          previewUrl="/"
          activePreviewRoute="/heart"
          previewRoutes={[
            { id: 'homepage', label: 'Homepage', url: '/' },
            {
              id: 'interactive-3d',
              label: 'Interactive 3D',
              url: '/heart',
              disabled: true,
              disabledTitle: 'Interactive 3D is currently disabled',
              disabledReason: 'Turn on Interactive 3D in Feature & Module Management to preview /heart.',
              disabledActionLabel: 'Enable Interactive 3D',
              onDisabledAction: onEnable,
            },
          ]}
          draftType="config"
          draftData={{ themePreset: 'classic' }}
        >
          <MockStudioEditor />
        </AdminPreviewLayout>
      </ToastProvider>
    );

    expect(screen.queryByTitle('Live Preview')).not.toBeInTheDocument();
    const notice = screen.getByTestId('preview-route-disabled-notice');
    expect(notice).toHaveTextContent(/Interactive 3D is currently disabled/i);

    fireEvent.click(within(notice).getByRole('button', { name: 'Enable Interactive 3D' }));
    expect(onEnable).toHaveBeenCalledTimes(1);

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();
  });

  it('switches mobile pane to Live Preview when controlled mobilePane prop changes', () => {
    const onMobilePaneChange = jest.fn();

    function ControlledPreviewHarness() {
      const [mobilePane, setMobilePane] = useState<'editor' | 'preview'>('editor');
      const [activeRoute, setActiveRoute] = useState('/');
      return (
        <ToastProvider>
          <AdminPreviewLayout
            previewUrl="/"
            activePreviewRoute={activeRoute}
            onPreviewRouteChange={setActiveRoute}
            mobilePane={mobilePane}
            onMobilePaneChange={(pane) => {
              setMobilePane(pane);
              onMobilePaneChange(pane);
            }}
            previewRoutes={[
              { id: 'homepage', label: 'Homepage', url: '/' },
              { id: 'interactive-3d', label: 'Interactive 3D', url: '/heart' },
            ]}
            draftType="config"
            draftData={{ themePreset: 'classic' }}
          >
            <button
              type="button"
              onClick={() => {
                setActiveRoute('/heart');
                setMobilePane('preview');
              }}
            >
              Preview 3D Scene
            </button>
          </AdminPreviewLayout>
        </ToastProvider>
      );
    }

    render(<ControlledPreviewHarness />);

    const editorTab = screen.getByTestId('studio-mobile-tab-editor');
    const previewTab = screen.getByTestId('studio-mobile-tab-preview');
    const rightPane = screen.getByTestId('studio-right-pane');

    expect(editorTab).toHaveAttribute('aria-selected', 'true');
    expect(previewTab).toHaveAttribute('aria-selected', 'false');
    expect(rightPane).toHaveClass('hidden');

    fireEvent.click(screen.getByRole('button', { name: 'Preview 3D Scene' }));

    expect(previewTab).toHaveAttribute('aria-selected', 'true');
    expect(editorTab).toHaveAttribute('aria-selected', 'false');
    expect(rightPane).toHaveClass('flex');
    expect((screen.getByTitle('Live Preview') as HTMLIFrameElement).getAttribute('src')).toBe(
      '/heart?preview=true'
    );

    // Clicking Editor tab calls onMobilePaneChange('editor')
    fireEvent.click(editorTab);
    expect(onMobilePaneChange).toHaveBeenCalledWith('editor');
    expect(editorTab).toHaveAttribute('aria-selected', 'true');
    expect(rightPane).toHaveClass('hidden');
  });

  it('supports arrow, Home, and End keyboard navigation with roving tabIndex on mobile tabs and exposes tabpanel roles without extra wrapper tab stops', async () => {
    const { container } = render(
      <ToastProvider>
        <AdminPreviewLayout
          previewUrl="/things-to-do"
          draftType="attractions"
          draftData={[]}
        >
          <MockStudioEditor />
        </AdminPreviewLayout>
      </ToastProvider>
    );

    const mobileTabs = screen.getByTestId('studio-mobile-tabs');
    expect(mobileTabs).toHaveAttribute('role', 'tablist');
    expect(mobileTabs).toHaveClass('md:hidden');

    const editorTab = within(mobileTabs).getByTestId('studio-mobile-tab-editor');
    const previewTab = within(mobileTabs).getByTestId('studio-mobile-tab-preview');
    const leftPane = screen.getByTestId('studio-left-pane');
    const rightPane = screen.getByTestId('studio-right-pane');

    expect(editorTab).toHaveAttribute('id', 'studio-mobile-tab-editor');
    expect(editorTab).toHaveAttribute('aria-controls', 'studio-left-pane');
    expect(editorTab).toHaveAttribute('aria-selected', 'true');
    expect(editorTab).toHaveAttribute('tabIndex', '0');

    expect(previewTab).toHaveAttribute('id', 'studio-mobile-tab-preview');
    expect(previewTab).toHaveAttribute('aria-controls', 'studio-right-pane');
    expect(previewTab).toHaveAttribute('aria-selected', 'false');
    expect(previewTab).toHaveAttribute('tabIndex', '-1');

    expect(leftPane).toHaveAttribute('role', 'tabpanel');
    expect(leftPane).toHaveAttribute('aria-labelledby', 'studio-mobile-tab-editor');
    expect(leftPane).not.toHaveAttribute('tabIndex');

    expect(rightPane).toHaveAttribute('role', 'tabpanel');
    expect(rightPane).toHaveAttribute('aria-labelledby', 'studio-mobile-tab-preview');
    expect(rightPane).not.toHaveAttribute('tabIndex');

    editorTab.focus();
    fireEvent.keyDown(editorTab, { key: 'ArrowRight' });
    expect(previewTab).toHaveFocus();
    expect(previewTab).toHaveAttribute('aria-selected', 'true');
    expect(previewTab).toHaveAttribute('tabIndex', '0');
    expect(editorTab).toHaveAttribute('tabIndex', '-1');

    fireEvent.keyDown(previewTab, { key: 'ArrowLeft' });
    expect(editorTab).toHaveFocus();
    expect(editorTab).toHaveAttribute('aria-selected', 'true');
    expect(editorTab).toHaveAttribute('tabIndex', '0');
    expect(previewTab).toHaveAttribute('tabIndex', '-1');

    fireEvent.keyDown(editorTab, { key: 'ArrowDown' });
    expect(previewTab).toHaveFocus();
    expect(previewTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(previewTab, { key: 'ArrowUp' });
    expect(editorTab).toHaveFocus();
    expect(editorTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(editorTab, { key: 'End' });
    expect(previewTab).toHaveFocus();
    expect(previewTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(previewTab, { key: 'Home' });
    expect(editorTab).toHaveFocus();
    expect(editorTab).toHaveAttribute('aria-selected', 'true');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('omits mobile tabs and exposes named region landmarks on desktop (>= 768px) viewports, transitioning cleanly to tabpanels on mobile (< 768px)', async () => {
    const originalMatchMedia = window.matchMedia;
    let isDesktopMatches = true;
    const listeners = new Set<() => void>();

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: jest.fn((query: string) => ({
        matches: query.includes('768px') ? isDesktopMatches : false,
        media: query,
        onchange: null,
        addEventListener: (_event: string, cb: () => void) => listeners.add(cb),
        removeEventListener: (_event: string, cb: () => void) => listeners.delete(cb),
        addListener: jest.fn(),
        removeListener: jest.fn(),
        dispatchEvent: jest.fn(),
      })),
    });

    try {
      const { container } = render(
        <ToastProvider>
          <AdminPreviewLayout
            previewUrl="/things-to-do"
            draftType="attractions"
            draftData={[]}
          >
            <MockStudioEditor />
          </AdminPreviewLayout>
        </ToastProvider>
      );

      // Desktop (>= 768px): mobile tabs are unmounted, panes expose named regions with preserved IDs
      expect(screen.queryByTestId('studio-mobile-tabs')).not.toBeInTheDocument();
      expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
      expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();

      const leftPane = screen.getByTestId('studio-left-pane');
      const rightPane = screen.getByTestId('studio-right-pane');

      expect(leftPane).toHaveAttribute('id', 'studio-left-pane');
      expect(leftPane).toHaveAttribute('role', 'region');
      expect(leftPane).toHaveAttribute('aria-label', 'Studio editor');
      expect(leftPane).not.toHaveAttribute('aria-labelledby');

      expect(rightPane).toHaveAttribute('id', 'studio-right-pane');
      expect(rightPane).toHaveAttribute('role', 'region');
      expect(rightPane).toHaveAttribute('aria-label', 'Studio preview');
      expect(rightPane).not.toHaveAttribute('aria-labelledby');

      expect(await axe(container)).toHaveNoViolations();

      // Transition to mobile (< 768px): mobile tabs mount and panes switch to valid tabpanels
      act(() => {
        isDesktopMatches = false;
        listeners.forEach((cb) => cb());
      });

      const mobileTabs = screen.getByTestId('studio-mobile-tabs');
      expect(mobileTabs).toHaveAttribute('role', 'tablist');
      expect(within(mobileTabs).getByTestId('studio-mobile-tab-editor')).toHaveAttribute(
        'aria-controls',
        'studio-left-pane'
      );
      expect(within(mobileTabs).getByTestId('studio-mobile-tab-preview')).toHaveAttribute(
        'aria-controls',
        'studio-right-pane'
      );

      expect(leftPane).toHaveAttribute('role', 'tabpanel');
      expect(leftPane).toHaveAttribute('aria-labelledby', 'studio-mobile-tab-editor');
      expect(leftPane).not.toHaveAttribute('aria-label');

      expect(rightPane).toHaveAttribute('role', 'tabpanel');
      expect(rightPane).toHaveAttribute('aria-labelledby', 'studio-mobile-tab-preview');
      expect(rightPane).not.toHaveAttribute('aria-label');

      expect(await axe(container)).toHaveNoViolations();
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });
});
